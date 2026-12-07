import XCTest

/// Offline integration request in an ordinary conversation, using only synthetic accounts.
final class IntegrationQuestionUITests: XCTestCase {
    private func launch(accounts: [[String: Any]]) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/push-responses.json")
        let live = FileManager.default.temporaryDirectory.appending(path: "integration-\(UUID().uuidString).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var conversation = try XCTUnwrap(responses["GET /agent/conversations/push-a"] as? [String: Any])
        var body = try XCTUnwrap(conversation["body"] as? [String: Any])
        body["credentialAccess"] = ["trelloIntegrationIds": []]
        body["messages"] = [["id": "integration", "role": "assistant", "parts": [[
            "type": "dynamic-tool", "toolCallId": "ask-trello", "toolName": "request_user_decision",
            "state": "output-available", "input": ["label": "Request a Trello connection", "category": "integration", "providers": ["trello"],
                "question": "Connect Trello for this conversation?"], "output": ["requestId": "ask-trello"]
        ]]]]
        conversation["body"] = body
        responses["GET /agent/conversations/push-a"] = conversation
        responses["GET /agent/conversations?kind=channel"] = ["status": 200, "body": ["conversations": []]]
        responses["GET /agent/credential-options"] = ["status": 200, "body": ["options": ["trelloIntegrations": accounts]]]
        responses["PATCH /agent/conversations/push-a/credentials"] = ["status": 200, "body": [:]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-open-links",
            "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/push-a"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        // An open question is a card in the chat itself, with no row to open first.
        XCTAssertTrue(app.staticTexts["Connect Trello for this conversation?"].waitForExistence(timeout: 30))
        return app
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testListsTheMembersAccountsAndSelectsOne() throws {
        continueAfterFailure = false
        let app = try launch(accounts: [
            ["integrationId": "preview-trello", "label": "Preview Trello", "username": "preview"],
            ["integrationId": "team-trello", "label": "Team board", "username": "team-boards"],
        ])
        let first = app.buttons["integration.account.preview-trello"]
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["integration.account.team-trello"].exists)
        XCTAssertFalse(first.isSelected)
        first.tap()
        XCTAssertTrue(NSPredicate(format: "isSelected == true").evaluate(with: first) || first.isSelected)
        shoot(app, "Integration question · accounts · light")
        app.buttons["integration.openConnectors"].tap()
        let connectors = app.navigationBars["Connectors"]
        XCTAssertTrue(connectors.waitForExistence(timeout: 30), "The inherited ConnectorsStore must be available in the sheet")
        connectors.buttons["Done"].tap()
        XCTAssertTrue(first.waitForExistence(timeout: 30))
    }

    func testASingleAccountIsListedBesideConnectingAnother() throws {
        continueAfterFailure = false
        let app = try launch(accounts: [["integrationId": "preview-trello", "label": "Preview Trello", "username": "preview"]])
        XCTAssertTrue(app.buttons["integration.account.preview-trello"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["integration.openConnectors"].exists)
        shoot(app, "Integration question · one account · light")
    }

    func testWithoutAccountsOnlyOffersToConnect() throws {
        continueAfterFailure = false
        let app = try launch(accounts: [])
        XCTAssertTrue(app.buttons["integration.openConnectors"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "integration.account.")).firstMatch.exists)
        shoot(app, "Integration question · no accounts · light")
    }
}
