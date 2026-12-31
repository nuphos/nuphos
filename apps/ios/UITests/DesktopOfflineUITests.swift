import XCTest

/// A desktop whose computer never answers ends in an offline message with Try again, not a
/// spinner that never stops (#7710). The fixture opens the desktop, then nothing answers its socket.
final class DesktopOfflineUITests: XCTestCase {
    func testUnreachableComputerShowsOfflineMessage() {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-offline-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        app.staticTexts["Sign-in helper"].firstMatch.tap()
        let more = app.buttons["chat.more"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        let button = app.buttons["Desktop"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        XCTAssertTrue(app.buttons["Close desktop"].waitForExistence(timeout: 10))
        let message = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'offline'")).firstMatch
        let shown = message.waitForExistence(timeout: 20)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "desktop-after-20s"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(shown, "The desktop kept spinning with no message")
        XCTAssertTrue(app.buttons["Try again"].exists)
    }
}
