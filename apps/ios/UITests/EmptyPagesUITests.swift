import XCTest

/// An empty Bots or Tasks page reads like the empty Inbox: the tab's icon, a title and a line on
/// what shows up there, on the same canvas. Uses a copy of the offline Bots fixture with no
/// conversations, rewritten before launch.
final class EmptyPagesUITests: XCTestCase {
    private var live: URL!
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "empty-pages-live-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let none: [String: Any] = ["status": 200, "body": ["conversations": [], "hasMore": false, "nextCursor": NSNull()]]
        responses["GET /agent/conversations"] = none
        responses["GET /agent/conversations?kind=channel"] = none
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testEmptyBotsAndTasksMatchTheEmptyInbox() {
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        // Each page is captured before it is checked, so a failing run still shows what it drew.
        XCTAssertTrue(app.tabBars.buttons["Bots"].waitForExistence(timeout: 10))
        let bots = app.otherElements["bots.empty"]
        _ = bots.waitForExistence(timeout: 10)
        shot("bots-empty")

        app.tabBars.buttons["Tasks"].tap()
        let tasks = app.otherElements["tasks.empty"]
        _ = tasks.waitForExistence(timeout: 10) || app.staticTexts["No tasks yet"].waitForExistence(timeout: 1)
        shot("tasks-empty")

        app.tabBars.buttons["Inbox"].tap()
        _ = app.otherElements["inbox.empty"].waitForExistence(timeout: 10)
        shot("inbox-empty")

        app.tabBars.buttons["Bots"].tap()
        XCTAssertTrue(bots.waitForExistence(timeout: 5), "An empty Bots page has no empty state")
        XCTAssertTrue(bots.staticTexts["No Bots yet"].exists)
        XCTAssertTrue(bots.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "A Bot is a teammate")).firstMatch.exists,
                      "The empty Bots page does not say what a Bot is")
        app.tabBars.buttons["Tasks"].tap()
        XCTAssertTrue(tasks.waitForExistence(timeout: 5), "An empty Tasks page has no empty state")
        XCTAssertTrue(tasks.staticTexts["No tasks yet"].exists)
        // Tasks lists no Bot-dispatched work (#2341), so the subtitle promises only what you start.
        XCTAssertTrue(tasks.staticTexts["Tasks you start show up here. Tap + to start one."].exists,
                      "The empty Tasks page has no subtitle, or still promises Bot work")
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
