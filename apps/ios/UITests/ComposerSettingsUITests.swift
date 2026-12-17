import XCTest

/// The composer's runtime, model, permissions, credentials and computers sit in one popover
/// behind one button, in place of a row of chips. Synthetic accounts only.
final class ComposerSettingsUITests: XCTestCase {
    func testOneButtonOpensEverySetting() throws {
        let app = try launch()
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        composer.tap()
        let settings = app.buttons["Composer settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "The composer has no settings button")
        for chip in ["Choose Credentials", "Choose computers", "Permission mode"] {
            XCTAssertFalse(app.buttons[chip].exists, "\(chip) is still a chip of its own")
        }
        settings.tap()
        for row in ["Runtime", "Credentials", "Computers"] {
            XCTAssertTrue(app.buttons["composer.setting.\(row)"].waitForExistence(timeout: 5), "The settings have no \(row)")
        }
        XCTAssertTrue(app.staticTexts["Permissions"].exists, "The settings have no Permissions")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Composer settings"
        shot.lifetime = .keepAlways
        add(shot)

        // A row opens its picker once the popover has closed.
        app.buttons["composer.setting.Computers"].tap()
        let computer = app.staticTexts["Demo MacBook"]
        XCTAssertTrue(computer.waitForExistence(timeout: 5), "Computers did not open its picker")

        // A change made there is still there, and the row counts it, when the settings open again.
        computer.tap()
        app.navigationBars.buttons["Done"].tap()
        settings.tap()
        let row = app.buttons["composer.setting.Computers"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.hasSuffix("1"), "Computers does not count the picked computer: \(row.label)")
    }

    private func launch() throws -> XCUIApplication {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/push-responses.json")
        let live = FileManager.default.temporaryDirectory.appending(path: "composer-settings-\(UUID().uuidString).json")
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
