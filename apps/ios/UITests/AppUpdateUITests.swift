import XCTest

final class AppUpdateUITests: XCTestCase {
    private func home(version: String) -> XCUIApplication {
        let app = XCUIApplication()
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = [
            "NUPHOS_PREVIEW_RESPONSES": fixture.path,
            "NUPHOS_PREVIEW_UPDATE": #"{"trackId":6812533633,"version":"\#(version)","minimumOsVersion":"18.0"}"#,
        ]
        return app
    }

    func testConversationLinkTakesPriority() {
        let app = home(version: "101.0.\(Int.random(in: 1...999999))")
        app.launchEnvironment["NUPHOS_PREVIEW_RESPONSES"] = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/agent-summary-responses.json").path
        app.launchArguments += ["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/dock-a"]
        app.launch()
        XCTAssertTrue(app.buttons["agent-summary-button"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["appUpdate.open"].exists)
    }

    func testUpdateLeavesThePrompt() {
        let app = home(version: "100.0.\(Int.random(in: 1...999999))")
        app.launch()
        let update = app.buttons["appUpdate.open"]
        XCTAssertTrue(update.waitForExistence(timeout: 10))
        update.tap()
        XCTAssertTrue(update.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 5))
    }

    func testNotNowReturnsToHomeAndSkipsThisVersionOnRelaunch() {
        continueAfterFailure = false
        let version = "99.0.\(Int.random(in: 1...999999))"
        let app = home(version: version)
        app.launch()
        let later = app.buttons["appUpdate.later"]
        XCTAssertTrue(later.waitForExistence(timeout: 10))
        XCTAssertTrue(later.isHittable)
        XCTAssertTrue(app.buttons["appUpdate.open"].isHittable)
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = "Update Nuphos"
        capture.lifetime = .keepAlways
        add(capture)
        later.tap()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(later.waitForExistence(timeout: 2))
    }
}
