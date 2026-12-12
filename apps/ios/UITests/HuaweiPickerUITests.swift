import XCTest

/// Huawei Cloud accounts show in the Credentials picker (#6120). Synthetic accounts only.
final class HuaweiPickerUITests: XCTestCase {
    func testCredentialsPickerListsHuaweiAccounts() throws {
        let app = try launch()
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        composer.tap()
        let chip = app.buttons["Choose Credentials"]
        XCTAssertTrue(chip.waitForExistence(timeout: 10))
        chip.tap()
        XCTAssertTrue(app.staticTexts["preview-org"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Huawei Cloud"].exists, "The picker needs a Huawei Cloud section")
        XCTAssertTrue(app.staticTexts["Acme Huawei"].exists, "The picker needs the Huawei account")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Credentials picker with a Huawei account"
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func launch() throws -> XCUIApplication {
        continueAfterFailure = false
        let fixture = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("tests/fixtures/push-responses.json")
        let live = FileManager.default.temporaryDirectory.appendingPathComponent("huawei-\(UUID().uuidString).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /agent/conversations?kind=channel"] = ["status": 200, "body": ["conversations": []]]
        responses["GET /agent/credential-options"] = ["status": 200, "body": ["options": [
            "githubInstallations": [["installationId": "preview-github", "accountLogin": "preview-org"]],
            "huaweiAccounts": [["accountId": "preview-huawei", "label": "Acme Huawei", "domainId": "d1", "idpId": "nuphos"]],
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
