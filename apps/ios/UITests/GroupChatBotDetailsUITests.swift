import XCTest

/// In a group chat, your Bot's name opens its details wherever it shows: among
/// the members, and on its posts, as it does in the Bot's own chat.
final class GroupChatBotDetailsUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-header-responses.json")
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let row = app.staticTexts["weekend-hike"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15))
    }

    private var details: XCUIElement { app.descendants(matching: .any)["bot-details-runtime"].firstMatch }

    func testBotAmongTheMembersOpensItsDetails() {
        app.buttons["bot-details-entry"].tap()
        let row = app.buttons["channel.bot.bot-trip"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Your Bot's row among the members cannot be tapped")
        row.tap()
        XCTAssertTrue(details.waitForExistence(timeout: 10), "Your Bot's row did not open its details")
        shot("group-chat-bot-details-from-members")
    }

    func testBotPostOpensItsDetails() {
        let sender = app.buttons["channel.sender.bot-trip"].firstMatch
        XCTAssertTrue(sender.waitForExistence(timeout: 10), "Your Bot's name on its post cannot be tapped")
        sender.tap()
        XCTAssertTrue(details.waitForExistence(timeout: 10), "Your Bot's name on its post did not open its details")
        shot("group-chat-bot-details-from-post")
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
