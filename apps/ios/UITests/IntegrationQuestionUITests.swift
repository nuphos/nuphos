import XCTest

/// Offline integration request in an ordinary conversation, using only synthetic accounts.
final class IntegrationQuestionUITests: XCTestCase {
    private func launch(accounts: [[String: Any]], input: [String: Any] = ["providers": ["trello"]]) throws -> XCUIApplication {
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
            "state": "output-available", "input": input.merging(["label": "Request a connection", "category": "integration",
                "question": "Connect Trello for this conversation?"]) { $1 }, "output": ["requestId": "ask-trello"]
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

    /// The question is plain text at the card's content inset, in line with the row text below it
    /// and not indented behind a quote bar. A row's text sits one inset in from its own edge,
    /// which is the card's edge.
    private func assertQuestionIsNotQuoted(_ app: XCUIApplication) {
        let question = app.staticTexts["integration.question"]
        let row = app.buttons["integration.openConnectors"]
        XCTAssertTrue(question.waitForExistence(timeout: 30))
        XCTAssertTrue(row.exists)
        XCTAssertEqual(question.frame.minX, row.frame.minX + 16, accuracy: 1)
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
        expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: first)
        waitForExpectations(timeout: 10)
        assertQuestionIsNotQuoted(app)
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
        assertQuestionIsNotQuoted(app)
        shoot(app, "Integration question · one account · light")
    }

    func testWithoutAccountsOnlyOffersToConnect() throws {
        continueAfterFailure = false
        let app = try launch(accounts: [])
        XCTAssertTrue(app.buttons["integration.openConnectors"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "integration.account.")).firstMatch.exists)
        assertQuestionIsNotQuoted(app)
        shoot(app, "Integration question · no accounts · light")
    }

    func testOwnCredentialsOnlyQuestionStillOffersConnectors() throws {
        continueAfterFailure = false
        let app = try launch(accounts: [["integrationId": "preview-trello", "label": "Preview Trello", "username": "preview"]],
                             input: ["credentials": [["provider": "personal", "id": "gmail"]]])
        let open = app.buttons["integration.openConnectors"]
        XCTAssertTrue(open.waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "integration.account.")).firstMatch.exists)
        open.tap()
        XCTAssertTrue(app.navigationBars["Connectors"].waitForExistence(timeout: 30))
    }
}
