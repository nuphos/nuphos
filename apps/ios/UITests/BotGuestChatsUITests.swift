import XCTest

/// A Bot's owner reads the chats it is in without them from Bot details (#5683, #7440).
/// Offline fixture with made-up chats.
final class BotGuestChatsUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ fixture: URL, open chat: String) {
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-no-animations", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let row = app.staticTexts[chat].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "The Bots page does not list \(chat)")
        row.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15), "\(chat) did not load")
    }

    private var fixture: URL {
        URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-header-responses.json")
    }

    private var rows: XCUIElementQuery { app.buttons.matching(identifier: "bot-guest-chat") }

    private func scroll(to element: XCUIElement) {
        for _ in 0..<6 where !(element.exists && element.isHittable) { app.swipeUp() }
    }

    func testTheOwnerReadsATeammatesChat() {
        launch(fixture, open: "Trip planner")
        app.buttons["bot-details-entry"].tap()
        XCTAssertTrue(app.buttons["bot-task-entry"].waitForExistence(timeout: 10), "Bot details did not open")

        let more = app.buttons["Show more"]
        scroll(to: more)
        XCTAssertTrue(app.staticTexts["Teammates’ chats"].exists, "Bot details has no Teammates’ chats")
        XCTAssertEqual(rows.count, 5, "Only the newest five are listed first")
        shot("bot-guest-chats-section")
        more.tap()
        XCTAssertEqual(rows.count, 6, "Show more did not list the rest")

        let chat = rows.matching(NSPredicate(format: "label CONTAINS 'Trip planner & Budget keeper'")).firstMatch
        for _ in 0..<4 where !chat.isHittable { app.swipeDown() }
        chat.tap()
        let question = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'two nights in Lisbon'")).firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 10), "The chat did not open")
        XCTAssertTrue(app.staticTexts["Read-only"].exists)
        XCTAssertFalse(app.textViews["chat.composer"].exists || app.textFields.firstMatch.isHittable, "The chat can be written in")
        shot("bot-guest-chat-transcript")
        app.navigationBars.buttons["Close"].tap()
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "Closing did not return to Bot details")
    }

    /// The server still lists the chats here, so only the app's owner check hides them.
    func testSomeoneElsesBotListsNoChats() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var bot = try XCTUnwrap(responses["GET /agent/conversations/bot-trip"] as? [String: Any])
        var body = try XCTUnwrap(bot["body"] as? [String: Any])
        body["isOwner"] = false
        body["canManage"] = false
        bot["body"] = body
        responses["GET /agent/conversations/bot-trip"] = bot
        // The Bot is not in the viewer's own list either.
        var list = try XCTUnwrap(responses["GET /agent/conversations"] as? [String: Any])
        list["body"] = ["conversations": [], "nextCursor": NSNull(), "hasMore": false] as [String: Any]
        responses["GET /agent/conversations"] = list
        let theirs = URL.temporaryDirectory.appending(path: "bot-guest-chats-theirs.json")
        try JSONSerialization.data(withJSONObject: responses).write(to: theirs)

        launch(theirs, open: "weekend-hike")
        app.buttons["bot-details-entry"].tap()
        let member = app.buttons["channel.bot.bot-trip"]
        XCTAssertTrue(member.waitForExistence(timeout: 10))
        member.tap()
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-runtime"].firstMatch.waitForExistence(timeout: 10))
        for _ in 0..<4 { app.swipeUp() }
        XCTAssertFalse(app.staticTexts["Teammates’ chats"].exists, "Someone else's Bot shows its chats")
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
