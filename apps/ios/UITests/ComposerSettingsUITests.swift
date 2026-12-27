import XCTest

/// The composer's runtime, model, permissions, credentials and computers sit in one sheet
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
        capture("Composer settings")

        // A row pushes its picker within the same sheet.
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

    func testNewTaskSettingsKeepAllRowsAndReturnToDraft() throws {
        let app = try launch(newTask: true)
        let create = app.buttons["New Task"]
        XCTAssertTrue(create.waitForExistence(timeout: 15))
        XCTAssertTrue(create.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        create.tap()
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        composer.tap()
        composer.typeText("Draft")
        capture("typing-draft")
        app.buttons["Composer settings"].tap()
        XCTAssertTrue(app.staticTexts["Effort"].waitForExistence(timeout: 10))
        capture("task-settings")
        for row in ["Runtime", "Model", "Credentials", "Computers"] {
            let button = app.buttons["composer.setting.\(row)"]
            XCTAssertTrue(button.isHittable, "Cannot reach \(row)")
            XCTAssertTrue(app.windows.firstMatch.frame.contains(button.frame), "\(row) is clipped at \(button.frame)")
        }
        app.buttons["composer.setting.Model"].tap()
        XCTAssertTrue(app.navigationBars["Model"].waitForExistence(timeout: 5))
        capture("model-picker")
        app.navigationBars.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        let focused = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: composer)
        XCTAssertEqual(XCTWaiter.wait(for: [focused], timeout: 5), .completed)
        XCTAssertEqual(composer.value as? String, "Draft")
        capture("returned-draft")
    }

    private func capture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func launch(newTask: Bool = false) throws -> XCUIApplication {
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
        if newTask {
            let runtime = "GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/agent-runtimes/11111111-1111-4111-8111-111111111111"
            responses[runtime + "/model-config"] = ["status": 200, "body": ["status": "ready", "options": [
                ["id": "model", "kind": "model", "name": "Model", "currentValue": "demo",
                 "options": [["value": "demo", "name": "Demo model"]]],
                ["id": "effort", "kind": "effort", "name": "Effort", "currentValue": "high",
                 "options": [["value": "high", "name": "High"]]],
            ]]]
        }
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent"]
        if !newTask {
            app.launchArguments += ["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/push-a"]
        }
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }
}
