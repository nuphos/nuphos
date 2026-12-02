import Foundation
import Network
@testable import ChatUnderTest

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// A store that stops reading a body after its first bytes until it is let go,
/// so an upload is caught in flight. URLProtocol stubs never report sent bytes,
/// so this is a real socket on the loopback interface.
private nonisolated final class StalledStore: @unchecked Sendable {
    private let listener = try! NWListener(using: .tcp, on: .any)
    private let queue = DispatchQueue(label: "stalled-store")
    private var connection: NWConnection?
    private var received = 0
    private var head: Data?
    private let headStart = 64 * 1024
    private var released = false
    private var connections = 0
    /// Lets every connection after the first through at once, with this many body bytes.
    var passAfterFirst: Int?

    var port: UInt16 { listener.port!.rawValue }

    func start() async {
        await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume() } }
            listener.newConnectionHandler = { [self] connection in
                self.connection = connection
                received = 0
                head = Data()
                released = false
                connections += 1
                connection.start(queue: queue)
                if let bytes = passAfterFirst, connections > 1 { released = true; read(until: bytes) } else { read() }
            }
            listener.start(queue: queue)
        }
    }

    /// Reads what the upload has sent, then lets it finish with a 200.
    func release(expecting bytes: Int) {
        queue.async { [self] in
            released = true
            read(until: bytes)
        }
    }

    private func read(until bytes: Int? = nil) {
        connection?.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, _, _ in
            received += data?.count ?? 0
            // Count the body only: drop the request head once it has arrived.
            if head != nil, let data {
                head!.append(data)
                if let end = head!.range(of: Data("\r\n\r\n".utf8)) {
                    received = head!.count - end.upperBound
                    head = nil
                }
            }
            if let bytes, head == nil, received >= bytes {
                let reply = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                connection?.send(content: Data(reply.utf8), completion: .contentProcessed { _ in })
            } else if released || received < headStart {
                read(until: bytes)
            }
        }
    }
}

/// The sending bubble reads the message's completedUnitCount; it must count
/// bytes while a file is still going out, not only once it is done.
@main
enum UploadProgressTests {
    static func main() async {
        // The bar shows a share only while files are going out; before the size
        // is known, and once every byte is out and the server is answering, it sweeps.
        let bar = Progress()
        check(bar.uploadedFraction == nil, "an upload of unknown size shows a share")
        bar.totalUnitCount = 32_000_000
        check(bar.uploadedFraction == 0, "an upload that has not started shows \(String(describing: bar.uploadedFraction))")
        bar.completedUnitCount = 16_000_000
        check(bar.uploadedFraction == 0.5, "half the bytes out shows \(String(describing: bar.uploadedFraction))")
        bar.completedUnitCount = 32_000_000
        check(bar.uploadedFraction == nil, "every byte out still shows a share")
        print("Upload bar share passed")

        let store = StalledStore()
        await store.start()
        // Each file is more than the loopback socket's send and receive buffers can
        // take while the store holds it (macOS grows each to 4 MB), so it is still going out.
        let sizes = [16 * 1024 * 1024, 16 * 1024 * 1024]
        let progress = Progress()
        progress.totalUnitCount = Int64(sizes.reduce(0, +))
        var sent: Int64 = 0
        for (index, size) in sizes.enumerated() {
            var request = URLRequest(url: URL(string: "http://127.0.0.1:\(store.port)/upload")!)
            request.httpMethod = "PUT"
            let tracker = UploadProgress(progress: progress, offset: sent)
            let upload = Task { try await URLSession.shared.upload(for: request, from: Data(count: size), delegate: tracker) }
            var inFlight: Int64 = 0
            for _ in 0..<100 where inFlight <= sent {
                try? await Task.sleep(for: .milliseconds(50))
                inFlight = progress.completedUnitCount
            }
            check(inFlight > sent && inFlight < sent + Int64(size),
                  "file \(index + 1) is in flight but the message reports \(inFlight) of \(progress.totalUnitCount) bytes")
            print("file \(index + 1) in flight: \(inFlight) of \(progress.totalUnitCount)")
            store.release(expecting: size)
            guard let (_, response) = try? await upload.value, (response as? HTTPURLResponse)?.statusCode == 200 else {
                check(false, "file \(index + 1) did not upload"); return
            }
            sent += Int64(size)
        }
        check(progress.completedUnitCount == progress.totalUnitCount,
              "every byte is out but the message reports \(progress.completedUnitCount) of \(progress.totalUnitCount)")
        print("Upload progress passed")

        // A store that takes the start of the body and then nothing more: the
        // send times out on the idle limit and goes again, and the second try lands.
        let stalled = StalledStore()
        let size = 8 * 1024 * 1024
        stalled.passAfterFirst = size
        await stalled.start()
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(stalled.port)/upload")!)
        request.httpMethod = "PUT"
        let again = Progress()
        again.totalUnitCount = Int64(size)
        let started = Date()
        guard let response = try? await WorkspaceAPI.put(request, .image(Data(count: size)), progress: again, offset: 0, idle: 1),
              (response as? HTTPURLResponse)?.statusCode == 200 else {
            check(false, "a stalled upload did not go again and land"); return
        }
        print("stalled upload landed on a retry after \(String(format: "%.1f", Date().timeIntervalSince(started)))s")
        print("Upload retry passed")
    }
}
