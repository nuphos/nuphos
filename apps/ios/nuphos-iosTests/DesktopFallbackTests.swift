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

    /// The WebSocket can drop first, as on a network change: the person keeps control then too (#7902).
    @Test func keepsControlWhenTheWebSocketDropsFirst() async throws {
        let relay = try Relay()
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "ws-first")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "ws-first", display: 0, device: "d")
        session.start()
        defer { session.stop() }

        try await until("the desktop shows") { session.phase == .live }
        session.setControlling(true)
        try await until("the first connection takes control") { relay.controls(on: 0).contains("human") }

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
