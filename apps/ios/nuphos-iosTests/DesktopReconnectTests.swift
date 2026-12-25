import Foundation
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// A desktop that was live comes back when its computer does, even if opening it fails once on the way (#7873).
@Suite(.serialized) struct DesktopReconnectTests {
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
    /// A browser tab says hello once its page is drawn, so its picture is on the way and is waited for.
    @Test func reconnectsWhenNoPictureFollowsTheHello() async throws {
        let relay = try Relay(pictures: { $0 != 1 })
        defer { relay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(relay.port)", token: "no-picture")
        let session = DesktopSession(teamId: "t", sessionId: "s", token: "no-picture", display: 0, device: "d")
        session.start()
        defer { session.stop() }
        let tabRelay = try Relay(pictures: { _ in false })
        defer { tabRelay.stop() }
        NuphosAPI.rememberOrigin("http://127.0.0.1:\(tabRelay.port)", token: "slow-tab")
        let tab = DesktopSession(teamId: "t", sessionId: "s", token: "slow-tab", browserTab: ("1", CGSize(width: 64, height: 64)))
        tab.start()
        defer { tab.stop() }

        try await until("the desktop shows") { session.phase == .live }
        relay.drop(0)

        try await until("the second connection opens", within: 8) { relay.connections >= 2 }
        try await Task.sleep(for: .seconds(2))
        #expect(session.phase == .connecting, "The old picture stands as live")
        try await until("a third connection shows the desktop", within: 25) { relay.connections >= 3 && session.phase == .live }
        #expect(tab.phase == .connecting && tabRelay.connections == 1, "The tab was cut while its picture was on the way")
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

        try await until("the desktop is back", within: 12) { relay.connections >= 2 && session.phase == .live }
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
