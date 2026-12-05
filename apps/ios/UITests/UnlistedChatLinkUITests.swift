import XCTest

/// A link to a Bot's chat that the Chats list has not loaded yet is read once and
/// opens as the chat, never as a Task first (#5799).
/// The fixture holds the chat's read for 3 s, so a Task screen shown while it is
/// on its way would be seen. Offline fixture with made-up chats.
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
        func shoot(_ name: String) {
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = name
            shot.lifetime = .keepAlways
            add(shot)
        }
        sleep(1)
        shoot("1-link-opening")
        let taskComposer = app.textViews["Ask Nuphos anything…"].firstMatch
        let botChat = app.buttons["bot-details-entry"]
        // Slow simulator runners take seconds per accessibility snapshot, so the wait is generous.
        let deadline = Date().addingTimeInterval(30)
        while !botChat.exists, Date() < deadline {
            XCTAssertFalse(taskComposer.exists, "The linked Bot chat showed the Task screen first")
        }
        XCTAssertTrue(botChat.exists, "The linked Bot chat did not open as a chat")
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 30),
                      "The linked chat did not load")
        shoot("2-chat-opened")
    }
}
