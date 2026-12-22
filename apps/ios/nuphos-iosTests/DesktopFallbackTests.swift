import Foundation
import Network
import Testing
@testable import nuphos_ios

/// Losing WebRTC reconnects over the WebSocket; the person keeps the control they had (#7829).
struct DesktopFallbackTests {
    @Test func keepsControlAcrossTheWebSocketFallback() async throws {
        let relay = try Relay()
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "fallback")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "fallback", display: 0, device: "d")
        session.start()
        defer { session.stop() }

        try await until("the desktop shows") { session.phase == .live }
        session.setControlling(true)
        try await until("the first connection takes control") { relay.controls(on: 0).contains("human") }

        // WebRTC drops after it showed the desktop: the session notes it and the connection ends.
        session.rtcLost()
        relay.drop(0)

        try await until("a second connection opens", within: 8) { relay.connections >= 2 }
        try await until("the second connection takes control back") { relay.controls(on: 1).contains("human") }
        #expect(session.controlling)
    }

    private func until(_ what: String, within seconds: Double = 5, _ done: () -> Bool) async throws {
        let start = Date()
        while !done() {
            if Date().timeIntervalSince(start) > seconds {
                Issue.record("Timed out waiting until \(what)")
                return
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }
}

/// The backend's desktop relay, as far as a session needs it: a WebSocket that opens a 64×64 RFB
/// desktop and records the control messages each connection sends.
nonisolated private final class Relay: @unchecked Sendable {
    private let listener: NWListener
    private let lock = NSLock()
    private var opened: [NWConnection] = []
    private var controlOwners: [[String]] = []

    init() throws {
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
}
