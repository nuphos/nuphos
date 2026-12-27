import XCTest

final class HomeShotUITests: XCTestCase {
    func testHome() {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 10) { allow.tap() }
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 15))
        sleep(2)
        shot("home-before")
        account.tap()
        XCTAssertTrue(app.buttons["account.current"].waitForExistence(timeout: 5))
        sleep(1)
        shot("account-before")
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
