import XCTest

/// Desktop's Credentials and Computers pickers each lead with an All switch: everything the owner
/// can use, ones added later included. The iOS pickers had only Select all. Synthetic accounts only.
final class AllSwitchPickerUITests: XCTestCase {
    func testCredentialsAndComputersPickersHaveAllSwitch() throws {
        let app = try launch()
        open(app, "Choose Credentials")
        XCTAssertTrue(app.staticTexts["preview-org"].waitForExistence(timeout: 5))
        keep(app, "Credentials picker")
        let credentials = app.switches["All credentials"]
        XCTAssertTrue(credentials.exists, "The Credentials picker needs an All credentials switch")
        app.navigationBars.buttons["Done"].tap()

        open(app, "Choose computers")
        XCTAssertTrue(app.staticTexts["Demo MacBook"].waitForExistence(timeout: 5))
        keep(app, "Computers picker")
        let computers = app.switches["All computers"]
        XCTAssertTrue(computers.exists, "The Computers picker needs an All computers switch")
    }

    /// A conversation stored with All shows the switch on and no list, as on the desktop.
    func testStoredAllHidesTheList() throws {
        let app = try launch(stored: ["githubInstallationIds": [], "allCredentials": true])
        open(app, "Choose Credentials")
        let all = app.switches["All credentials"]
        XCTAssertTrue(all.waitForExistence(timeout: 5), "The Credentials picker needs an All credentials switch")
        XCTAssertEqual(all.value as? String, "1", "A stored All shows on")
        XCTAssertFalse(app.staticTexts["preview-org"].exists, "All hides the list")
        XCTAssertFalse(app.buttons["Select all"].exists || app.buttons["Clear all"].exists, "All has nothing to select")
        keep(app, "Credentials picker, stored All")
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

    private func launch(stored: [String: Any]? = nil) throws -> XCUIApplication {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/push-responses.json")
        let live = FileManager.default.temporaryDirectory.appending(path: "all-switch-\(UUID().uuidString).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        if let stored {
            var conversation = try XCTUnwrap(responses["GET /agent/conversations/push-a"] as? [String: Any])
            var body = try XCTUnwrap(conversation["body"] as? [String: Any])
            body["credentialAccess"] = stored
            conversation["body"] = body
            responses["GET /agent/conversations/push-a"] = conversation
        }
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
