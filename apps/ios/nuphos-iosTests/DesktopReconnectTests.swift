import Foundation
import Testing
@testable import nuphos_ios

/// A desktop that was live comes back when its computer does, even if opening it fails once on the way (#7873).
struct DesktopReconnectTests {
    @Test func reconnectsAfterOneFailedOpen() async throws {
        let relay = try Relay()
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "reconnect")
        // The computer is still coming back when the second open asks: the relay answers 404.
        OpenStub.statuses = [200, 404, 200]
        URLProtocol.registerClass(OpenStub.self)
        defer { URLProtocol.unregisterClass(OpenStub.self) }
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "reconnect")
        session.start()
        defer { session.stop() }

        try await until("the desktop shows") { session.phase == .live }
        relay.drop(0)

        // The first open succeeded, the second got a 404, so the second connection is the third open.
        try await until("the second connection is live again", within: 12) { relay.connections >= 2 && session.phase == .live }
        #expect(session.phase == .live, "The desktop gave up instead of retrying: \(session.phase)")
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

/// The open request (`POST …/runtime-desktop/<session>`), answered with the next status in turn.
private final class OpenStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var statuses: [Int] = []
    private static let lock = NSLock()

    override class func canInit(with request: URLRequest) -> Bool {
        request.httpMethod == "POST" && request.url?.host == "127.0.0.1" && request.url?.path.hasSuffix("/runtime-desktop/s") == true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let status = Self.lock.withLock { Self.statuses.isEmpty ? 200 : Self.statuses.removeFirst() }
        let body = Data((status == 200 ? #"{"display":0}"# : #"{}"#).utf8)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
