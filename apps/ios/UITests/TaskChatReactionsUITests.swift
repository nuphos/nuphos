import XCTest

/// Reactions in a Task chat (#5471), on the preview fixtures: the first one comes
/// from "Add reaction" in the text menu, links in an answer still open, and an
/// answer waiting for approval takes none.
final class TaskChatReactionsUITests: XCTestCase {
    private let question = "Summarize what changed in the release notes draft."
    private let answer = "Release notes add three items: faster sign-in, a clearer billing page, and offline drafts."
    private var app: XCUIApplication!

    func testHoldingTextOffersAddReactionAndThePickedEmojiStays() throws {
        continueAfterFailure = false
        try launch()
        let reply = text(beginningWith: "Release notes add three items")
        XCTAssertTrue(reply.waitForExistence(timeout: 30), "The answer did not load")
        XCTAssertEqual(app.buttons.matching(identifier: "reaction.add").count, 0, "An add button shows before any reaction")

        hold(reply, offPrefix: true)
        XCTAssertTrue(menuItem("Copy").exists)
        let add = menuItem("Add reaction")
        XCTAssertTrue(add.exists, "No Add reaction in the answer's text menu")
        shot(app, "answer-menu")
        add.tap()
        let check = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "reaction.recent.✅", "✅")).firstMatch
        XCTAssertTrue(check.waitForExistence(timeout: 5), "The picker did not open")
        check.tap()

        // A failed save takes the chip back; the fixture answers the PUT, so it stays.
        let chip = app.buttons["reaction.✅"].firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 10), "The picked emoji did not show")
        sleep(2)
        XCTAssertTrue(chip.exists, "The reaction was taken back")
        XCTAssertEqual(chip.label, "You reacted with ✅")
        XCTAssertEqual(app.buttons.matching(identifier: "reaction.add").count, 1, "The reacted answer has its add button")

        hold(text(beginningWith: question))
        XCTAssertTrue(menuItem("Add reaction").exists, "No Add reaction in the user's message menu")
        shot(app, "reacted")
    }

    /// The answer's text keeps its own delegate: a link in it still opens.
    func testTappingALinkInAnAnswerOpensIt() throws {
        continueAfterFailure = false
        try launch()
        let reply = text(beginningWith: "Release notes add three items")
        XCTAssertTrue(reply.waitForExistence(timeout: 30), "The answer did not load")
        // "Release notes" is the link, at the start of the answer's first line.
        reply.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 10)).tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "Tapping the link did not open it")
        shot(safari, "link-opened")
    }

    func testAnAnswerWaitingForApprovalTakesNoReaction() throws {
        continueAfterFailure = false
        try launch(waiting: true)
        let reply = text(beginningWith: "Release notes add three items")
        XCTAssertTrue(reply.waitForExistence(timeout: 30), "The answer did not load")
        sleep(2)
        XCTAssertFalse(app.buttons["reaction.👀"].exists, "A reaction shows on an answer still waiting for approval")
        XCTAssertEqual(app.buttons.matching(identifier: "reaction.add").count, 0)
        hold(reply, offPrefix: true)
        XCTAssertFalse(menuItem("Add reaction").exists, "Add reaction offered while the turn waits")
        shot(app, "waiting")
    }

    /// Opens the dock Task with the question and an answer holding a link; with
    /// `waiting`, the answer also asks to run a command, and a teammate reacted to it.
    private func launch(waiting: Bool = false) throws {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        let data = try Data(contentsOf: fixtures.appending(path: "dock-responses.json"))
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let key = "GET /agent/conversations/dock-a"
        var entry = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        let linked = answer.replacingOccurrences(of: "Release notes", with: "[Release notes](https://example.com/release-notes)")
        var parts: [[String: Any]] = [["type": "step-start"], ["type": "text", "text": linked]]
        var reply: [String: Any] = ["id": "assistant-dock-a", "role": "assistant", "parts": parts]
        if waiting {
            parts.append(["type": "tool", "toolName": "bash", "toolCallId": "call-publish", "state": "approval-requested",
                          "input": ["command": "publish-notes --draft"], "approval": ["id": "approval-publish"]])
            reply["parts"] = parts
            reply["reactions"] = [["emoji": "👀", "by": [["type": "user", "id": "teammate", "name": "Mei Tan"]]]]
        }
        body["messages"] = [
            ["id": "user-dock-a", "role": "user", "parts": [["type": "text", "text": question]],
             "metadata": ["version": 1, "sender": ["type": "user", "id": "preview", "displayName": "Test sender"]]],
            reply,
        ]
        entry["body"] = body
        responses[key] = entry
        responses["PUT /agent/conversations/dock-a/messages/assistant-dock-a/reactions/✅"] = ["status": 200, "body": ["ok": true]]
        let live = FileManager.default.temporaryDirectory.appending(path: "task-reactions-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-open-links",
                               "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/dock-a"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
    }

    private func text(beginningWith prefix: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    /// An item of the system's text menu, not a chip row's add button of the same name.
    private func menuItem(_ label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND identifier != %@", label, "reaction.add")).firstMatch
    }

    /// Holds the text until its menu is up: a word selected, the system's items shown.
    /// `offPrefix` holds the first line's end, away from the answer's leading link.
    private func hold(_ element: XCUIElement, offPrefix: Bool = false) {
        if offPrefix {
            element.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: element.frame.width * 0.75, dy: 10)).press(forDuration: 1.2)
        } else {
            element.press(forDuration: 1.2)
        }
        let found = menuItem("Copy").waitForExistence(timeout: 5)
        shot(app, "menu-after-hold")
        print("DIAG7743 menuItems=\(app.menuItems.allElementsBoundByIndex.map(\.label)) found=\(found)")
        XCTAssertTrue(found, "The long press showed no text menu")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
