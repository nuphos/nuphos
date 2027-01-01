import XCTest

/// A web address in a message opens on a tap however it is written: a Markdown
/// link, a bare URL, or a URL alone in inline code, and wherever it is read: in
/// a chat or in a panel over one. Synthetic offline posts and fictional
/// addresses; no provider or customer account is used.
final class MessageLinkUITests: XCTestCase {
    private let url = "https://example.com/docs/setup"
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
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

    /// A Markdown document opened from its card.
    func testLinksInAMarkdownArtifactOpen() throws {
        try checkPanel(closedBy: "toolCard.close") { text in
            let shown: [String: Any] = ["artifactId": "setup-notes", "title": "Setup notes", "kind": "markdown"]
            try launch(fixture: "tool-card-responses.json", conversation: "task-cards", extra: [], messages: [
                post("ask", text: "Write the setup notes."),
                ["id": "notes", "role": "assistant", "parts": [
                    ["type": "tool-render_artifact", "toolCallId": "notes", "state": "output-available",
                     "input": shown.merging(["label": "Show the notes", "content": text]) { $1 },
                     "output": shown.merging(["characters": text.count]) { $1 }],
                    ["type": "text", "text": "The notes are ready."],
                ]],
            ])
            tap(app.buttons["artifact.card"].firstMatch)
        }
    }

    /// A question opened from its card under a chat post.
    func testLinksInAQuestionOpenedFromAPostOpen() throws {
        try checkPanel(closedBy: "entity.openTask") { text in
            var asking = post("asking", text: "One question is open.")
            asking["parts"] = [["type": "text", "text": "One question is open."],
                               ["type": "entity-ref", "kind": "decision", "id": "setup-question"]]
            try launch(fixture: "channel-responses.json", conversation: "chat-release", extra: ["-page", "agent"], messages: [asking], responses: [
                "POST /teams/\(team)/entity-refs/resolve": ["refs": [
                    ["kind": "decision", "id": "setup-question", "accessible": true, "title": "Follow the setup notes?",
                     "status": "pending", "target": ["sessionId": "task-setup"]],
                ]],
                "GET /agent/conversations?pendingDecision=true": question(in: "task-setup", body: text),
            ])
            tap(app.buttons["entity.decision.setup-question"].firstMatch)
            tap(app.buttons["Background"])
        }
    }

    /// An object that question names, which no post does, opens once the question has closed.
    func testAnObjectInAQuestionOpenedFromAPostOpens() throws {
        continueAfterFailure = false
        var asking = post("asking", text: "One question is open.")
        asking["parts"] = [["type": "text", "text": "One question is open."],
                           ["type": "entity-ref", "kind": "decision", "id": "setup-question"]]
        try launch(fixture: "channel-responses.json", conversation: "chat-release", extra: ["-page", "agent"], messages: [asking], responses: [
            "POST /teams/\(team)/entity-refs/resolve": ["refs": [
                ["kind": "decision", "id": "setup-question", "accessible": true, "title": "Follow the setup notes?",
                 "status": "pending", "target": ["sessionId": "task-setup"]],
                ["kind": "todo", "id": "todo-setup", "accessible": true, "title": "Write the setup notes", "status": "open",
                 "target": ["sessionId": "task-setup"]],
            ]],
            "GET /agent/conversations?pendingDecision=true":
                question(in: "task-setup", body: "[The to-do](nuphos://todo/todo-setup) tracks the notes."),
        ])
        tap(app.buttons["entity.decision.setup-question"].firstMatch)
        tap(app.buttons["Background"])
        tapLink(in: "tracks the notes.")
        XCTAssertTrue(app.navigationBars["Todo"].waitForExistence(timeout: 15), "The linked to-do did not open")
        XCTAssertTrue(app.descendants(matching: .any)["entity.todo.todo-setup"].exists)
        shot(app, "linked to-do")
    }

    /// The same question opened from the Task's summary.
    func testLinksInAQuestionOpenedFromTheSummaryOpen() throws {
        try checkPanel(closedBy: "Close question") { text in
            try launch(fixture: "agent-summary-responses.json", conversation: "dock-a", extra: [], messages: [
                post("ask", text: "Prepare the setup."),
            ], responses: ["GET /agent/conversations?pendingDecision=true": question(in: "dock-a", body: text)])
            tap(app.buttons["agent-summary-button"])
            tap(app.scrollViews["agent-summary-list"].staticTexts["Follow the setup notes?"].firstMatch)
            tap(app.buttons["Background"])
        }
        XCTAssertFalse(app.buttons["Close summary"].exists, "The summary stayed under the linked plan")
    }

    /// Reads one link at a time in the panel `open` shows: a web address opens in Safari, and a
    /// Nuphos page opens in the app, with the panel gone from over it.
    private func checkPanel(closedBy button: String, open: (String) throws -> Void) throws {
        continueAfterFailure = false
        try open("[Setup guide](\(url)) explains the first run.")
        try tapStart(of: "explains the first run.")

        try open("[Release task](https://nuphos.ai/teams/\(team)/agent/task-linked) tracks the rest.")
        tapLink(in: "tracks the rest.")
        XCTAssertTrue(message("This is the linked task.").waitForExistence(timeout: 15), "The linked task did not open")
        XCTAssertTrue(app.buttons[button].waitForNonExistence(timeout: 5), "The panel stayed over the linked task")
        shot(app, "linked task")

        try open("[Release plan](https://nuphos.ai/teams/\(team)/plans/plan-linked) lists the steps.")
        tapLink(in: "lists the steps.")
        XCTAssertTrue(app.navigationBars["#12"].waitForExistence(timeout: 15), "The linked plan did not open")
        shot(app, "linked plan")
        app.navigationBars["#12"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["#12"].waitForNonExistence(timeout: 5))
        XCTAssertFalse(app.buttons[button].exists, "The panel stayed under the linked plan")
    }

    private func tap(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 30), "\(element) did not load")
        element.tap()
    }

    private func question(in session: String, body: String) -> [String: Any] {
        ["conversations": [[
            "sessionId": session, "teamId": team, "title": "Prepare the setup", "firstMessage": "Prepare the setup",
            "messageCount": 1, "createdAt": "2026-11-03T08:00:00Z", "lastActiveAt": "2026-11-03T09:40:00Z",
            "isOwner": true, "readOnly": false, "agentRuntime": "codex",
            "inputRequests": [["id": "setup-question", "question": "Follow the setup notes?", "body": body,
                               "options": ["Yes", "Not yet"], "category": "preference",
                               "askedAt": "2026-11-03T09:30:00Z", "status": "open"]],
        ]], "nextCursor": NSNull(), "hasMore": false]
    }

    /// Taps the link in the message ending in `ending`, and expects Safari to open it.
    private func tapStart(of ending: String) throws {
        tapLink(in: ending)
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "Tapping the link in \"\(ending)\" did not open it")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
    }

    /// The message with `text`. Its label ends in a line break, so it is matched with CONTAINS.
    /// A question's sheet also says it as plain text under its title, which has no links.
    private func message(_ text: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND identifier != 'question.context'", text)).firstMatch
    }

    /// Taps the start of the message ending in `ending`, where its link is.
    private func tapLink(in ending: String) {
        let text = message(ending)
        XCTAssertTrue(text.waitForExistence(timeout: 30), "\(ending) did not load")
        shot(app, ending)
        text.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 10)).tap()
    }

    private func launch(fixture: String, conversation: String, extra: [String], messages: [[String: Any]],
                        responses more: [String: Any] = [:]) throws {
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
        // What a panel's Nuphos links open.
        responses["GET /agent/conversations/task-linked"] = ["status": 200, "body": [
            "sessionId": "task-linked", "teamId": team, "title": "Linked task", "messagesFirstIndex": 0, "messageCount": 1,
            "isOwner": true, "readOnly": false, "messages": [post("linked", text: "This is the linked task.")],
        ]]
        responses["GET /agent/plans/plan-linked"] = ["status": 200, "body": [
            "id": "plan-linked", "teamId": team, "number": 12, "title": "Release plan", "status": "proposed",
        ]]
        for (request, body) in more { responses[request] = ["status": 200, "body": body] }
        let live = FileManager.default.temporaryDirectory.appending(path: "message-links-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + extra +
            ["-open-links", "https://nuphos.ai/teams/\(team)/agent/\(conversation)"]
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
