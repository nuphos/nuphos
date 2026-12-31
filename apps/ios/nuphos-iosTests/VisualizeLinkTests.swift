import SwiftUI
import Testing
import UIKit
import WebKit
@testable import nuphos_ios

/// A link tapped on a reply's `nuphos-visualize` page goes where the reply's text links go. Each case hosts
/// the reply, clicks the link on the running page and records who was handed it.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(5)))
enum VisualizeLinkTests {
    private static let conversation = "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/launch-review"
    private static let plan = "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/plans/launch-plan"
    private static let external = "https://example.com/launch"

    @Test(arguments: [conversation, plan, external])
    static func opensThroughTheReplysHandler(link: String) async throws {
        var handled: [String] = [], left: [String] = []
        try await click(link, onLink: { handled.append($0.absoluteString) }, leave: { left.append($0.absoluteString) },
                        until: { !handled.isEmpty || !left.isEmpty })
        #expect(handled == [link])
        #expect(left.isEmpty, "The link left the app")
    }

    @Test static func withoutAHandlerNuphosPagesOpenInTheApp() async throws {
        let push = PushNotifications.shared
        let target = push.pendingTarget
        push.pendingTarget = nil
        defer { push.pendingTarget = target }
        var left: [String] = []
        try await click(conversation, leave: { left.append($0.absoluteString) },
                        until: { push.pendingTarget != nil || !left.isEmpty })
        #expect(push.pendingTarget?.sessionId == "launch-review")
        #expect(left.isEmpty, "The link left the app")

        try await click(external, leave: { left.append($0.absoluteString) }, until: { !left.isEmpty })
        #expect(left == [external])
    }

    @Test static func opensNothingWithoutATap() async throws {
        var opened: [String] = []
        try await click(conversation, tapped: false, onLink: { opened.append($0.absoluteString) },
                        leave: { opened.append($0.absoluteString) }, until: { !opened.isEmpty }, wait: .seconds(2))
        #expect(opened.isEmpty)
    }

    /// Shows a reply holding a page with one link, clicks it, and waits until `until` or `wait` has passed.
    private static func click(_ link: String, tapped: Bool = true, onLink: ((URL) -> Void)? = nil, leave: @escaping (URL) -> Void,
                              until done: () -> Bool, wait: Duration = .seconds(10)) async throws {
        let reply = "Here is the plan.\n\n```nuphos-visualize\n<a id=\"link\" href=\"\(link)\">Open</a>\n```"
        let host = UIHostingController(rootView: AssistantMarkdown(text: reply, onLink: onLink)
            .environment(\.openURL, OpenURLAction { leave($0); return .handled }))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()

        let page = try #require(find(WKWebView.self, in: host.view), "The page is not in the reply")
        // WebKit can take over a minute to start a page's process on a CI simulator, so loading has no
        // deadline of its own: the suite's time limit ends a page that never loads.
        while (try? await page.evaluateJavaScript("document.readyState === 'complete' && !!document.getElementById('link')")) as? Bool != true {
            try await Task.sleep(for: .milliseconds(100))
        }
        // What the page's own tap recognizer calls: without it the gate drops the link.
        if tapped { _ = (page.navigationDelegate as? NSObject)?.perform(Selector(("tapped"))) }
        _ = try await page.evaluateJavaScript("document.getElementById('link').click(); true")
        _ = await poll(for: wait) { done() }
    }

    private static func poll(for limit: Duration, _ condition: () async throws -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + limit
        while ContinuousClock.now < deadline {
            if (try? await condition()) == true { return true }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return false
    }

    private static func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let match = view as? T { return match }
        return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
}
