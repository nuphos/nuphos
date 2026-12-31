import XCTest

final class ConversationTriggersUITests: XCTestCase {
    /// The email Trigger is read last, from the list opened again from the title,
    /// because Edit closes the sheet.
    func testTaskSummaryOpensTriggersWhoseRowsOpenTheirDetailsAndEditStartsAMessage() throws {
        let app = try openTriggers()
        XCTAssertTrue(app.switches["Enable Production alerts"].exists)
        XCTAssertTrue(app.switches["Enable Weekly dependency review"].exists)
        // A Trigger Nuphos paused says why, and what to do about it.
        XCTAssertTrue(app.buttons["trigger-row-weekly"].label.contains("Sign the agent in again"), app.buttons["trigger-row-weekly"].label)
        shoot("triggers-2096-ios")

        // A Trigger card in a channel opens the details directly, so they say why too.
        app.buttons["trigger-row-weekly"].firstMatch.tap()
        let reason = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Sign the agent in again")).firstMatch
        XCTAssertTrue(reason.waitForExistence(timeout: 5))
        shoot("trigger-paused-details-ios")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // The switch is its own control: flipping it leaves the list where it is.
        app.switches["Enable Weekly dependency review"].firstMatch.tap()
        XCTAssertFalse(app.staticTexts["trigger-instruction"].waitForExistence(timeout: 2), "The switch opened the row")
        XCTAssertTrue(app.buttons["trigger-row-digest"].isHittable)

        app.buttons["trigger-row-digest"].firstMatch.tap()
        let instruction = app.staticTexts["trigger-instruction"].firstMatch
        XCTAssertTrue(instruction.waitForExistence(timeout: 5))
        XCTAssertEqual(instruction.label, "Summarize the pull requests merged since yesterday and post the list here.")
        shoot("trigger-details-4095-ios")

        app.buttons["trigger-edit"].firstMatch.tap()
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["trigger-edit"].exists, "Edit left the sheet open")
        XCTAssertEqual(composer.value as? String, "Edit your trigger “Morning PR digest”: ")
        shoot("trigger-edit-4095-ios")

        showTriggersFromSummary(app)
        // An email or calendar Trigger runs when its event arrives, so it never has a next run.
        let row = app.buttons["trigger-row-inbox"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.contains("When a new email arrives"), row.label)
        XCTAssertFalse(row.label.contains("No upcoming runs"), row.label)
        shoot("trigger-email-5721-ios")

        row.tap()
        XCTAssertTrue(app.staticTexts["trigger-instruction"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["When a new email arrives"].firstMatch.exists)
        XCTAssertFalse(app.staticTexts["No upcoming runs"].firstMatch.exists, "The details still say No upcoming runs")
        shoot("trigger-email-details-5721-ios")
    }

    func testReadOnlyTaskCanInspectTriggersWithoutEditing() throws {
        let app = try openTriggers(readOnly: true)
        XCTAssertFalse(app.switches["Enable Weekly dependency review"].firstMatch.isEnabled)
        app.buttons["trigger-row-digest"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["trigger-instruction"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["trigger-edit"].exists)
    }

    private func openTriggers(readOnly: Bool = false) throws -> XCUIApplication {
        var fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/conversation-triggers-responses.json")
        if readOnly {
            var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
            let route = "GET /agent/conversations/push-a"
            var entry = try XCTUnwrap(responses[route] as? [String: Any])
            var detail = try XCTUnwrap(entry["body"] as? [String: Any])
            detail["isOwner"] = false
            detail["readOnly"] = true
            entry["body"] = detail
            responses[route] = entry
            let copy = FileManager.default.temporaryDirectory.appending(path: "viewer-\(UUID().uuidString).json")
            try JSONSerialization.data(withJSONObject: responses).write(to: copy)
            addTeardownBlock { try? FileManager.default.removeItem(at: copy) }
            fixture = copy
        }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let conversation = app.staticTexts["Preview push-a"].firstMatch
        XCTAssertTrue(conversation.waitForExistence(timeout: 15))
        conversation.tap()
        showTriggersFromSummary(app)
        return app
    }

    private func showTriggersFromSummary(_ app: XCUIApplication) {
        let title = app.buttons["agent-summary-button"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        XCTAssertTrue(title.isHittable)
        title.tap()
        let entry = app.buttons["summary-trigger-digest"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        for _ in 0..<4 {
            if entry.isHittable { break }
            app.scrollViews["agent-summary-list"].swipeUp()
        }
        entry.tap()
        XCTAssertTrue(app.buttons["trigger-row-digest"].waitForExistence(timeout: 10))
    }

    private func shoot(_ name: String) {
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = name
        capture.lifetime = .keepAlways
        add(capture)
    }
}
