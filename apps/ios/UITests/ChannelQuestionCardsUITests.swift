import XCTest

/// Offline: a Bot's chat with an approval and a secret request open among its posts.
/// Each card is a row of its own: none is drawn over a post or another card.
final class ChannelQuestionCardsUITests: XCTestCase {
    private var live: URL!

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testOpenQuestionsDoNotOverlapThePosts() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "question-cards-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-release"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["faces"] = [["id": "bot-release", "name": "Release Lead", "agent": ["avatar": "05"]]]
        detail["body"] = body
        responses["GET /agent/conversations/chat-release"] = detail
        responses["GET /agent/conversations?pendingDecision=true"] = ["status": 200, "body": [
            "conversations": [[
                "sessionId": "bot-release", "teamId": "64b5f1c2e4b0a1d2c3e4f5a6", "title": "Release Lead",
                "firstMessage": "Release Lead", "messageCount": 4, "createdAt": "2026-11-03T08:00:00Z",
                "lastActiveAt": "2026-11-03T09:40:00Z", "isOwner": true, "readOnly": false, "agentRuntime": "claude-code",
                "avatar": "05", "inputRequests": [
                    ["id": "q-merge", "category": "approval", "question": "Merge the 1.4 release branch?",
                     "body": "CI passed and the reviewer approved.", "options": ["Merge", "Hold off", "Change something first"],
                     "askedAt": "2026-11-03T09:30:00Z", "status": "open"],
                    ["id": "q-key", "category": "credential", "question": "The staging smoke test needs a test API key.",
                     "secretName": "STAGING_TEST_KEY", "askedAt": "2026-11-03T09:35:00Z", "status": "open"],
                ]]],
            "parents": [], "nextCursor": NSNull(), "hasMore": false]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        app.staticTexts["release-planning"].firstMatch.tap()
        XCTAssertTrue(app.secureTextFields["Paste the value"].waitForExistence(timeout: 15), "The secret card is not in the Bot's chat")
        XCTAssertTrue(app.staticTexts["Merge the 1.4 release branch?"].exists, "The approval card is not in the Bot's chat")
        sleep(2)
        shot("channel-question-cards")

        // Every row on screen keeps to its own band of the transcript.
        let transcript = app.collectionViews["chat.transcript"]
        let rows = transcript.cells.allElementsBoundByIndex.map(\.frame)
            .filter { !$0.isEmpty && $0.intersects(app.windows.firstMatch.frame) }
            .sorted { $0.minY < $1.minY }
        XCTAssertGreaterThan(rows.count, 2, "Too few rows on screen to compare")
        for (above, below) in zip(rows, rows.dropFirst()) {
            XCTAssertLessThanOrEqual(above.maxY, below.minY + 1, "Rows overlap: \(above) and \(below)")
        }
    }

    /// The simulator's screen only; also saved to `NUPHOS_SHOTS` when the run sets it.
    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["NUPHOS_SHOTS"] {
            try? screenshot.pngRepresentation.write(to: URL(filePath: dir).appending(path: "\(name).png"))
        }
    }
}
