import XCTest

/// Desktop's Credentials and Computers pickers each lead with an All switch: everything the owner
/// can use, ones added later included. The iOS pickers had only Select all. Synthetic accounts only.
final class AllSwitchPickerUITests: XCTestCase {
    func testCredentialsPickerHasAllSwitch() throws {
        let app = try launch()
        open(app, "Choose Credentials")
        XCTAssertTrue(app.staticTexts["preview-org"].waitForExistence(timeout: 5))
        keep(app, "Credentials picker")
        let all = app.switches["All credentials"]
        XCTAssertTrue(all.exists, "The Credentials picker needs an All credentials switch")
        all.tap()
        XCTAssertEqual(all.value as? String, "1")
        XCTAssertTrue(app.buttons["Clear all"].exists, "Turning All on ticks every row")
        keep(app, "Credentials picker, All on")
    }

    func testComputersPickerHasAllSwitch() throws {
        let app = try launch()
        open(app, "Choose computers")
        XCTAssertTrue(app.staticTexts["Demo MacBook"].waitForExistence(timeout: 5))
        keep(app, "Computers picker")
        let all = app.switches["All computers"]
        XCTAssertTrue(all.exists, "The Computers picker needs an All computers switch")
        all.tap()
        XCTAssertEqual(all.value as? String, "1")
        keep(app, "Computers picker, All on")
        app.staticTexts["Demo MacBook"].tap()
        XCTAssertEqual(all.value as? String, "0", "Unticking a row turns All off")
    }

    private func open(_ app: XCUIApplication, _ chip: String) {
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        composer.tap()
        let button = app.buttons[chip]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func launch() throws -> XCUIApplication {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/push-responses.json")
        let live = FileManager.default.temporaryDirectory.appending(path: "all-switch-\(UUID().uuidString).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /agent/conversations?kind=channel"] = ["status": 200, "body": ["conversations": []]]
        responses["GET /agent/credential-options"] = ["status": 200, "body": ["options": [
            "githubInstallations": [["installationId": "preview-github", "accountLogin": "preview-org"]],
            "devices": [["deviceId": "demo-macbook", "label": "Demo MacBook", "platform": "darwin"]],
        ]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-open-links",
            "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/push-a"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }
}
