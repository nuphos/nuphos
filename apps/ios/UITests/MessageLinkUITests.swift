import XCTest

/// A web address in a message opens on a tap however it is written: a Markdown
/// link, a bare URL, or a URL alone in inline code. Synthetic offline posts and
/// a fictional address; no provider or customer account is used.
final class MessageLinkUITests: XCTestCase {
    private let url = "https://example.com/docs/setup"
    private var app: XCUIApplication!

    func testEveryLinkFormInAChannelPostOpens() throws {
        continueAfterFailure = false
        try launch(fixture: "channel-responses.json", conversation: "chat-release", extra: ["-page", "agent"], messages: [
            post("label", text: "[Setup guide](\(url)) explains the first run."),
            post("bare", text: "\(url) lists every step."),
            post("code", text: "`\(url)` has the commands."),
        ])
        for ending in ["explains the first run.", "lists every step.", "has the commands."] {
            try tapStart(of: ending)
        }
    }

    func testALinkInInlineCodeInATaskAnswerOpens() throws {
        continueAfterFailure = false
        try launch(fixture: "dock-responses.json", conversation: "dock-a", extra: [], messages: [
            post("user-dock-a", text: "Where is the setup guide?"),
            ["id": "assistant-dock-a", "role": "assistant",
             "parts": [["type": "step-start"], ["type": "text", "text": "`\(url)` has the commands."]]],
        ])
        try tapStart(of: "has the commands.")
    }

    /// Taps the start of the message ending in `ending`, where its link is, and
    /// expects Safari to open it. The label ends in a line break, so it is
    /// matched with CONTAINS.
    private func tapStart(of ending: String) throws {
        let message = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", ending)).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 30), "\(ending) did not load")
        shot(app, ending)
        message.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 10)).tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "Tapping the link in \"\(ending)\" did not open it")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
    }

    private func launch(fixture: String, conversation: String, extra: [String], messages: [[String: Any]]) throws {
        let file = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(fixture)")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        let key = "GET /agent/conversations/\(conversation)"
        var entry = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        body["messages"] = messages
        body["messageCount"] = messages.count
        body["timelineEvents"] = []
        entry["body"] = body
        responses[key] = entry
        let live = FileManager.default.temporaryDirectory.appending(path: "message-links-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + extra +
            ["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/\(conversation)"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
    }

    private func post(_ id: String, text: String) -> [String: Any] {
        ["id": id, "role": "user", "parts": [["type": "text", "text": text]],
         "metadata": ["version": 1, "sender": ["type": "agent", "id": "agent-ops", "displayName": "Preview Bot"],
                      "sentAt": "2026-11-03T09:23:00.000Z", "sourceSessionId": "agent-ops"],
         "createdAt": "2026-11-03T09:23:00.000Z"]
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
