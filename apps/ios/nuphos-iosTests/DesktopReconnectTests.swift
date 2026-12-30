import Foundation
import Network
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// A desktop that was live comes back when its computer does, even if opening it fails once on the way (#7873).
@Suite(.serialized) struct DesktopReconnectTests {
    /// Longer than the app takes when one more attempt brings no picture: it cuts that one after up to 16 s
    /// and tries again, 23 s of waits after the drop with the backoffs.
    private static let comeBack = 25.0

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
        try await until("the second connection is live again (\(relay.connections) opened, \(session.phase))", within: Self.comeBack) { relay.connections >= 2 && session.phase == .live }
        #expect(session.phase == .live, "The desktop gave up instead of retrying: \(session.phase)")
    }

    /// A computer that keeps refusing after its picture was live says why, not that it may be offline (#8528).
    @Test func saysWhyTheComputerRefusesAfterALivePicture() async throws {
        let relay = try Relay()
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "refused-later")
        OpenStub.statuses = [200, 409, 409, 409]
        URLProtocol.registerClass(OpenStub.self)
        defer { URLProtocol.unregisterClass(OpenStub.self) }
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "refused-later")
        session.start()
        defer { session.stop() }

        try await until("the desktop shows") { session.phase == .live }
        relay.drop(0)
        try await until("the desktop gives up", within: 25) { if case .failed = session.phase { true } else { false } }
        #expect(session.phase == .failed(OpenStub.refusal))
    }

    /// A `computer` card connects without opening first, so the reason comes with the refused handshake.
    @Test func saysWhyTheHandshakeWasRefused() async throws {
        let listener = try NWListener(using: .tcp, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { _, _, _, _ in
                let answer = "HTTP/1.1 409 Conflict\r\nX-Nuphos-Refusal: It%E2%80%99s%20off.\r\nContent-Length: 0\r\n\r\n"
                connection.send(content: Data(answer.utf8), completion: .idempotent)
            }
        }
        listener.start(queue: .global())
        ready.wait()
        defer { listener.cancel() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(listener.port!.rawValue)", token: "refused-card")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "refused-card", display: 0, device: "d")
        session.start()
        defer { session.stop() }

        try await until("the desktop fails") { if case .failed = session.phase { true } else { false } }
        #expect(session.phase == .failed("It’s off."))
    }

    /// The first connection says hello before its picture: that is still connecting, not coming back.
    @MainActor @Test func connectsUntilTheFirstPicture() async throws {
        let relay = try Relay(pictures: { _ in false })
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "first-picture")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "first-picture", display: 0, device: "d")
        let window = try self.window(showing: session)
        session.start()
        defer { session.stop(); window.isHidden = true }

        try await until("the computer says hello") { session.screenSize != .zero }
        try await Task.sleep(for: .milliseconds(500))
        save(window, "connecting")
        #expect(session.phase == .connecting && !session.hasShown)
    }

    /// The computer comes back and says hello, but no picture follows: the last one must not stay up as if live.
    @Test func reconnectsWhenNoPictureFollowsTheHello() async throws {
        let relay = try Relay(pictures: { $0 != 1 })
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "no-picture")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "no-picture", display: 0, device: "d")
        session.start()
        defer { session.stop() }

        try await until("the desktop shows") { session.phase == .live }
        relay.drop(0)

        try await until("the second connection opens", within: 8) { relay.connections >= 2 }
        try await Task.sleep(for: .seconds(2))
        #expect(session.phase == .connecting, "The old picture stands as live")
        try await until("a third connection shows the desktop", within: 25) { relay.connections >= 3 && session.phase == .live }
    }

    /// A browser tab's first picture is one message, so a slow one looks like silence after the hello: it is
    /// waited for longer than a desktop's, but not for good.
    @Test func waitsLongerForATabsPictureButNotForGood() async throws {
        let slowRelay = try Relay(pictures: { _ in false }), silentRelay = try Relay(pictures: { _ in false })
        defer { slowRelay.stop(); silentRelay.stop() }
        func open(_ token: String, _ relay: Relay) -> DesktopSession {
            NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: token)
            let tab = DesktopSession(teamId: "t", sessionId: "s", token: token, browserTab: ("1", CGSize(width: 64, height: 64)))
            tab.firstPicture = .seconds(2)
            tab.start()
            return tab
        }
        let slow = open("slow-tab", slowRelay), silent = open("silent-tab", silentRelay)
        defer { slow.stop(); silent.stop() }

        // A desktop is cut after 4 s here: the hello, then 2 s without a message.
        try await Task.sleep(for: .seconds(6))
        #expect(slow.phase == .connecting && slowRelay.connections == 1, "The tab was cut while its picture was on the way")
        slowRelay.show(on: 0)
        try await until("the slow tab shows") { slow.phase == .live }

        try await until("the silent tab gives up", within: 20) { if case .failed = silent.phase { true } else { false } }
        #expect(silentRelay.connections == 1)
    }

    /// What the person sees: the last picture stays with "Reconnecting…" on top, then the desktop resumes.
    @MainActor @Test func showsReconnectingWhileTheComputerComesBack() async throws {
        let relay = try Relay()
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "reconnect-view")
        OpenStub.statuses = [200, 404, 200]
        URLProtocol.registerClass(OpenStub.self)
        defer { URLProtocol.unregisterClass(OpenStub.self) }
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "reconnect-view")
        let window = try self.window(showing: session)
        session.start()
        defer { session.stop(); window.isHidden = true }

        try await until("the desktop shows") { session.phase == .live }
        relay.drop(0)
        try await Task.sleep(for: .milliseconds(1500))
        save(window, "reconnecting")
        if case .failed = session.phase { Issue.record("The desktop failed while reconnecting: \(session.phase)") }

        try await until("the desktop is back (\(relay.connections) opened, \(session.phase))", within: Self.comeBack) { relay.connections >= 2 && session.phase == .live }
        try await Task.sleep(for: .milliseconds(500))
        save(window, "resumed")
    }

    @MainActor private func window(showing session: DesktopSession) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = UIHostingController(rootView: DesktopScreen(desktop: session, close: {}))
        window.makeKeyAndVisible()
        return window
    }

    private func save(_ window: UIWindow, _ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["DESKTOP_SHOTS"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: directory).appending(path: "\(name).png"))
    }

    private func until(_ what: @autoclosure () -> String, within seconds: Double = 5, _ done: () -> Bool) async throws {
        let start = Date()
        while !done() {
            if Date().timeIntervalSince(start) > seconds {
                Issue.record("Timed out waiting until \(what())")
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
    static let refusal = "Sharing was stopped on this computer."

    override class func canInit(with request: URLRequest) -> Bool {
        request.httpMethod == "POST" && request.url?.host == "127.0.0.1" && request.url?.path.hasSuffix("/runtime-desktop/s") == true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let status = Self.lock.withLock { Self.statuses.isEmpty ? 200 : Self.statuses.removeFirst() }
        let refused = #"{"error":{"message":"\#(Self.refusal)"}}"#
        let body = Data((status == 200 ? #"{"display":0}"# : status == 409 ? refused : #"{}"#).utf8)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
