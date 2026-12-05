import XCTest

/// A link to a Bot's chat that the Chats list has not loaded yet opens as a session
/// first, then switches to the chat once its kind is known (#5799).
/// The fixture holds the chat's own read for 3 s so it lands after the Chats list,
/// the order in which the switch was lost. Offline fixture with made-up chats.
final class UnlistedChatLinkUITests: XCTestCase {
    func testAnUnlistedBotChatOpensAsAChat() {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-header-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push",
                               "-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/chat-bot-unlisted"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        // The link opens a Task, then the chat, and each reads the conversation the fixture
        // holds for 3 s. On a slow runner that took longer than 15 s (#5526).
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 30),
                      "The linked chat did not load")
        XCTAssertTrue(app.buttons["bot-details-entry"].waitForExistence(timeout: 10),
                      "The linked Bot chat stayed a Task instead of opening as a chat")
    }
}
