import XCTest

final class AgentSummaryUITests: XCTestCase {
    func testSummaryShowsConversationContextWithoutMacDock() throws {
        continueAfterFailure = false
        let app = launch()
        let button = app.buttons["agent-summary-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        XCTAssertTrue(app.staticTexts["Task summary"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["dock-search"].exists)
        XCTAssertFalse(app.buttons["dock-new-tab"].exists)
        // The summary's row: the chat behind asks the same question.
        let row = app.scrollViews["agent-summary-list"].staticTexts["Ship the release after checks pass?"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        shot("agent-summary-top")
        row.tap()
        XCTAssertTrue(app.buttons["Ship it"].waitForExistence(timeout: 5))
        app.buttons["Close question"].tap()
        for _ in 0..<4 {
            if app.staticTexts["Improve mobile navigation"].isHittable { break }
            app.scrollViews["agent-summary-list"].swipeUp()
        }
        XCTAssertTrue(app.staticTexts["Changes"].exists)
        XCTAssertTrue(app.staticTexts["#42 · open"].exists)
        XCTAssertTrue(app.staticTexts["Improve mobile navigation"].exists)
        XCTAssertTrue(app.staticTexts["Review accessibility"].exists)
        shot("agent-summary-work")
        for _ in 0..<4 {
            if app.staticTexts["Daily release check"].isHittable { break }
            app.scrollViews["agent-summary-list"].swipeUp()
        }
        XCTAssertTrue(app.staticTexts["Daily release check"].exists)
        XCTAssertTrue(app.buttons["Close summary"].isHittable)
        shot("agent-summary-files-and-schedules")
        app.buttons["Close summary"].tap()
        XCTAssertTrue(button.waitForExistence(timeout: 5))
    }

    func testSummaryEmptyStateDoesNotShowWorkspaceNavigation() throws {
        continueAfterFailure = false
        let app = launch(empty: true)
        let button = app.buttons["agent-summary-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        XCTAssertTrue(app.staticTexts["No questions waiting for you."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Favorites"].exists)
        XCTAssertFalse(app.textFields["dock-search"].exists)
        shot("agent-summary-empty")
        app.buttons["Close summary"].tap()
    }

    /// What an open command shows starts at the row's left edge, however narrow it is.
    func testAnOpenCommandShowsItsOutputAtTheLeft() throws {
        let app = launch(empty: true, tools: [
            ["id": "test", "terminal": ["status": "running", "command": "npm test", "output": "ok 1"]],
            ["id": "wait", "terminal": ["status": "running", "command": "sleep 60"]],
        ])
        let button = app.buttons["agent-summary-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        let list = app.scrollViews["agent-summary-list"]
        // The last row first, so the row above it does not move it. With no output it says "Running".
        for (command, shown) in [("sleep 60", "Running"), ("npm test", "ok 1")] {
            let row = list.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", command)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10))
            let texts = list.staticTexts.matching(NSPredicate(format: "label == %@", shown))
            let before = texts.count
            row.tap()
            XCTAssertTrue(texts.element(boundBy: before).waitForExistence(timeout: 5), "\(command) shows nothing")
            // Every row's own subtitle says "Running" too. What the row opened is the lowest one.
            let left = texts.allElementsBoundByIndex.map(\.frame).max { $0.minY < $1.minY }?.minX ?? 0
            XCTAssertEqual(left, row.frame.minX, accuracy: 1, "\(command) shows \"\(shown)\" away from the left edge")
        }
        shot("agent-summary-command-output")
    }

    /// A question answered from the summary closes, and leaves the summary's list.
    func testAnAnswerClosesTheQuestion() throws {
        continueAfterFailure = false
        let app = launch()
        let button = app.buttons["agent-summary-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        let question = app.scrollViews["agent-summary-list"].staticTexts["Ship the release after checks pass?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10))
        question.tap()
        XCTAssertTrue(app.buttons["Ship it"].waitForExistence(timeout: 5))
        app.buttons["Ship it"].tap()
        app.buttons["question.send"].tap()
        XCTAssertTrue(app.buttons["Close question"].waitForNonExistence(timeout: 5), "The answered question stays open")
        XCTAssertTrue(app.staticTexts["No questions waiting for you."].waitForExistence(timeout: 5),
                      "The answered question is still listed")
    }

    /// A link opens its chat while the lists behind it still load: a slow runner loads them for
    /// longer than the wait for the chat.
    func testALinkOpensItsChatBeforeTheListsLoad() throws {
        let app = launch(listDelay: 12_000)
        XCTAssertTrue(app.buttons["agent-summary-button"].waitForExistence(timeout: 10), "The chat waited for the lists")
    }

    private func launch(empty: Bool = false, tools: [[String: Any]] = [], listDelay: Int? = nil) -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/agent-summary-responses.json")
        var responses = try! JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as! [String: Any]
        responses["POST /agent/conversations/dock-a/decisions/summary-question/answer"] = ["status": 200, "body": ["ok": true]]
        if empty {
            var detail = responses["GET /agent/conversations/dock-a"] as! [String: Any]
            var body = detail["body"] as! [String: Any]
            body["runtimeState"] = ["schemaVersion": 2, "state": "idle", "phase": "idle", "tools": tools]
            detail["body"] = body
            responses["GET /agent/conversations/dock-a"] = detail
            var parent = body
            parent["inputRequests"] = []
            responses["GET /agent/conversations"] = ["status": 200, "body": ["conversations": [parent], "hasMore": false]]
            responses["GET /agent/conversations?pendingDecision=true"] = ["status": 200, "body": ["conversations": [], "hasMore": false]]
            responses["GET /agent/conversations/dock-a/resources"] = ["status": 200, "body": ["resources": []]]
            responses["GET /agent/triggers"] = ["status": 200, "body": []]
            responses["GET /agent-sessions/dock-a/teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/downloads"] = ["status": 200, "body": ["groups": []]]
        }
        if let listDelay {
            var favorites = responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/favorites"] as! [String: Any]
            favorites["delayMs"] = listDelay
            responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/favorites"] = favorites
        }
        let file = FileManager.default.temporaryDirectory.appending(path: "summary-\(UUID().uuidString).json")
        try! JSONSerialization.data(withJSONObject: responses).write(to: file)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/dock-a", "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": file.path]
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
