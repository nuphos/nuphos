import Foundation
import Network
import Testing
@testable import nuphos_ios

/// A computer card whose computer is off must end in a message, not spin (#7710).
struct DesktopUnreachableTests {
    /// A server that takes the connection and never answers, as a relay whose host is gone does.
    private func silentServer() throws -> (NWListener, UInt16) {
        let listener = try NWListener(using: .tcp, on: .any)
        let held = Held()
        listener.newConnectionHandler = { connection in
            held.add(connection)
            connection.start(queue: .global())
        }
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.start(queue: .global())
        ready.wait()
        return (listener, listener.port!.rawValue)
    }

    private func phase(of session: DesktopSession, within seconds: Double) async throws -> DesktopSession.Phase {
        let start = Date()
        session.start()
        defer { session.stop() }
        while Date().timeIntervalSince(start) < seconds {
            if case .failed = session.phase { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        return session.phase
    }

    @Test func silentHostFailsWithOfflineMessage() async throws {
        let (listener, port) = try silentServer()
        defer { listener.cancel() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(port)", token: "silent")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "silent", display: 0, device: "d")
        let result = try await phase(of: session, within: 14)
        guard case .failed(let message) = result else { Issue.record("still \(result)"); return }
        #expect(message.contains("offline"))
    }

    @Test func refusedConnectionFailsWithoutRetrying() async throws {
        NuphosAPI.rememberOrigin("http://127.0.0.1:1", token: "refused")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "refused", display: 0, device: "d")
        let result = try await phase(of: session, within: 6)
        guard case .failed = result else { Issue.record("still \(result)"); return }
    }
}

private final class Held: @unchecked Sendable {
    private var connections: [NWConnection] = []
    private let lock = NSLock()
    func add(_ connection: NWConnection) { lock.withLock { connections.append(connection) } }
}
