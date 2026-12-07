import XCTest

/// A Bot's update_self calls show as a "Settings changed" card with a diff, in a Task view and in
/// a Bot's chat (#5953). The chat comes from a real backend's read-back of three update_self calls.
final class SettingsCardUITests: XCTestCase {
    private var app: XCUIApplication!

    private func launch(_ arguments: [String]) {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/settings-card-responses.json")
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + arguments
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func assertCards(_ name: String) {
        XCTAssertTrue(element("settingsChange.card").waitForExistence(timeout: 15), "No settings card")
        XCTAssertTrue(app.staticTexts["Settings changed"].firstMatch.exists)
        shot("\(name)-card")
        let toggle = app.buttons["Show changes"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 5), "No Show changes button")
        toggle.tap()
        XCTAssertTrue(app.buttons["Hide changes"].waitForExistence(timeout: 10), "The diff did not open")
        shot("\(name)-diff")
    }

    func testATasksSettingsChangeIsACard() {
        launch(["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/task-cards"])
        assertCards("task")
    }

    func testABotsChatShowsTheSettingsChange() {
        launch(["-page", "chats"])
        let row = app.staticTexts["Trip planner"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "The Bots page does not list Trip planner")
        row.tap()
        assertCards("bot")
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
