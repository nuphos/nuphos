import Foundation
import Network

/// The backend's desktop relay, as far as a session needs it: a WebSocket that opens a 64×64 RFB
/// desktop, answers the first request for a picture with a black one, and records the control messages
/// each connection sends.
nonisolated final class Relay: @unchecked Sendable {
    private let listener: NWListener
    private let lock = NSLock()
    private var opened: [NWConnection] = []
    private var controlOwners: [[String]] = []
    /// Which connections get a picture; the others only the hello, as from a host that cannot capture its screen.
    private let pictures: @Sendable (Int) -> Bool

    init(pictures: @escaping @Sendable (Int) -> Bool = { _ in true }) throws {
        self.pictures = pictures
        let parameters = NWParameters.tcp
        let websocket = NWProtocolWebSocket.Options()
        websocket.autoReplyPing = true
        parameters.defaultProtocolStack.applicationProtocols.insert(websocket, at: 0)
        listener = try NWListener(using: parameters, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [unowned self] connection in self.accept(connection) }
        listener.start(queue: .global())
        ready.wait()
    }

    var port: UInt16 { listener.port!.rawValue }

    var connections: Int { lock.withLock { opened.count } }
    func controls(on index: Int) -> [String] { lock.withLock { index < controlOwners.count ? controlOwners[index] : [] } }
    func drop(_ index: Int) { lock.withLock { opened[index] }.cancel() }
    func show(on index: Int) { send(Self.picture, on: lock.withLock { opened[index] }) }

    func stop() {
        listener.cancel()
        lock.withLock { opened }.forEach { $0.cancel() }
    }

    private func accept(_ connection: NWConnection) {
        let index = lock.withLock {
            opened.append(connection)
            controlOwners.append([])
            return opened.count - 1
        }
        connection.stateUpdateHandler = { [unowned self] state in
            if case .ready = state { self.send(Self.desktop, on: connection) }
        }
        connection.start(queue: .global())
        receive(on: connection, index: index)
    }

    private func receive(on connection: NWConnection, index: Int) {
        connection.receiveMessage { [weak self] data, _, _, error in
            guard let self, error == nil else { return }
            if let data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               object["t"] as? String == "control", let owner = object["owner"] as? String {
                self.lock.withLock { self.controlOwners[index].append(owner) }
            }
            // The whole screen asked for: a FramebufferUpdateRequest that is not incremental.
            if let data, let request = Data(base64Encoded: data), request.starts(with: [3, 0]), self.pictures(index) {
                self.send(Self.picture, on: connection)
            }
            self.receive(on: connection, index: index)
        }
    }

    private func send(_ bytes: [UInt8], on connection: NWConnection) {
        let context = NWConnection.ContentContext(identifier: "rfb", metadata: [NWProtocolWebSocket.Metadata(opcode: .binary)])
        connection.send(content: Data(bytes), contentContext: context, isComplete: true, completion: .idempotent)
    }

    /// Version, security None, its result, and a 64×64 ServerInit named "test".
    private static let desktop: [UInt8] = Array("RFB 003.008\n".utf8) + [1, 1] + [0, 0, 0, 0]
        + [0, 64, 0, 64] + [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]
        + [0, 0, 0, 4] + Array("test".utf8)

    /// An update with one raw rectangle, the whole screen.
    private static let picture: [UInt8] = [0, 0, 0, 1] + [0, 0, 0, 0, 0, 64, 0, 64] + [0, 0, 0, 0]
        + [UInt8](repeating: 0, count: 64 * 64 * 4)
}
