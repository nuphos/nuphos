import XCTest

/// A message the server refuses stays in the chat as not sent, with the reason
/// under it (#5951). Uses a copy of the offline chats fixture with an idle
/// native runtime conversation whose chat request answers 500.
final class FailedSendUITests: XCTestCase {
    private let sessionId = "agent-staging"
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let reason = "The runtime could not take this message."
    private var live: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "failed-send-live-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /agent/conversations/\(sessionId)"] = ["status": 200, "body": conversation()]
        responses["POST /agent/chat"] = ["status": 500, "body": ["error": ["message": reason]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testARefusedMessageShowsItsReasonOnTheNotSentBubble() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "-preview-home", "-preview-no-push",
            "-open-links", "https://nuphos.ai/teams/\(teamId)/agent/\(sessionId)",
        ]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let transcript = app.collectionViews["chat.transcript"]
        XCTAssertTrue(transcript.cells.firstMatch.waitForExistence(timeout: 15), "The conversation did not load")
        let composer = app.textViews.firstMatch
        composer.tap()
        composer.typeText("Restart the crashed pods")
        app.buttons["Send"].firstMatch.tap()

        XCTAssertTrue(transcript.staticTexts["Not sent"].waitForExistence(timeout: 10), "The message is not marked as not sent")
        XCTAssertTrue(transcript.staticTexts[reason].exists, "The reason is not shown on the bubble")
        XCTAssertEqual(transcript.staticTexts.matching(identifier: reason).count, 1, "The reason is shown more than once")
        XCTAssertTrue(transcript.buttons["Retry"].exists && transcript.buttons["Edit"].exists)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "not-sent-with-reason"
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// A Claude Code conversation whose last turn failed, with the runtime idle.
    private func conversation() -> [String: Any] {
        let messages: [[String: Any]] = [
            ["id": "m0", "role": "user", "createdAt": "2026-11-03T09:00:00.000Z",
             "parts": [["type": "text", "text": "Check the staging cluster and restart any crashed pods."]]],
            ["id": "m1", "role": "assistant", "createdAt": "2026-11-03T09:00:05.000Z",
             "parts": [
                ["type": "text", "text": "Listing the pods in staging first.", "state": "done"],
             ]],
        ]
        return [
            "sessionId": sessionId,
            "title": "Check the staging cluster",
            "messages": messages,
            "messagesFirstIndex": 0,
            "messageCount": messages.count,
            "transcriptUpdatedAt": "2026-11-03T09:02:00.000Z",
            "isOwner": true,
            "canManage": true,
            "readOnly": false,
            "agentRuntime": "claude-code",
            "runtimeId": "11111111-1111-4111-8111-111111111111",
            "runtimeLabel": "Preview Codex",
            "runtimeState": [
                "schemaVersion": 2,
                "epoch": "test",
                "revision": 3,
                "state": "idle",
                "phase": "idle",
                "label": "Ready",
                "actions": ["send": true, "cancel": false, "reply": false, "steer": false],
            ],
        ]
    }
}
