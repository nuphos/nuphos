import XCTest

/// A conversation of an end-to-end encrypted team on a device without the team key (#7149): the message says
/// why it cannot be read, never the ciphertext, and a send is refused with the reason.
final class TeamTextUITests: XCTestCase {
    private let sessionId = "agent-staging"
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let envelope = "e2e1.1." + String(repeating: "Q", count: 90)
    private var responses: URL!
    private var requests: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        let folder = fixture.deletingLastPathComponent()
        responses = folder.appending(path: "team-text-\(UUID().uuidString).json")
        requests = folder.appending(path: "team-text-\(UUID().uuidString).jsonl")
        var answers = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        answers["GET /teams/\(teamId)"] = ["status": 200, "body": ["encryption": ["state": "on"]]]
        answers["GET /teams/\(teamId)/vault/team-key"] = ["status": 200, "body": ["recipients": [], "versions": []]]
        answers["GET /agent/conversations/\(sessionId)"] = ["status": 200, "body": conversation()]
        try JSONSerialization.data(withJSONObject: answers).write(to: responses)
    }

    override func tearDown() {
        for file in [responses, requests] { file.map { try? FileManager.default.removeItem(at: $0) } }
    }

    func testWithoutTheTeamKeyAChatSaysWhyAndSendsNothing() throws {
        for dark in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "-preview-home", "-preview-no-push",
                "-open-links", "https://nuphos.ai/teams/\(teamId)/agent/\(sessionId)",
            ]
            app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": responses.path, "NUPHOS_PREVIEW_REQUESTS": requests.path]
            XCUIDevice.shared.appearance = dark ? .dark : .light
            app.launch()

            let transcript = app.collectionViews["chat.transcript"]
            let unread = transcript.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "does not hold the team key", "does not hold the team key"))
            XCTAssertTrue(unread.firstMatch.waitForExistence(timeout: 20), "The message does not say why it cannot be read")
            XCTAssertFalse(app.debugDescription.contains("e2e1."), "Ciphertext is on the screen")

            let composer = app.textViews.firstMatch
            composer.tap()
            composer.typeText("Restart the crashed pods")
            app.buttons["Send"].firstMatch.tap()
            XCTAssertTrue(transcript.staticTexts["Not sent"].waitForExistence(timeout: 10), "The message is not marked as not sent")
            let reason = "Not sent. This device needs the team key first. Ask for it in Account, under the team’s name."
            XCTAssertTrue(transcript.staticTexts[reason].exists, "The reason is not shown on the bubble")
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = "team-text-ios-no-key-\(dark ? "dark" : "light")"
            shot.lifetime = .keepAlways
            add(shot)
            app.terminate()
        }
        let sent = (try? String(contentsOf: requests, encoding: .utf8)) ?? ""
        XCTAssertTrue(sent.contains("GET /teams/\(teamId)"), "The requests were not recorded")
        XCTAssertFalse(sent.contains("POST /agent/chat"), "A turn left the device")
        XCTAssertFalse(sent.contains("Restart the crashed pods"), "The words left the device")
    }

    private func conversation() -> [String: Any] {
        let messages: [[String: Any]] = [
            ["id": "m0", "role": "user", "createdAt": "2026-11-03T09:00:00.000Z", "parts": [["type": "text", "text": envelope]]],
            ["id": "m1", "role": "assistant", "createdAt": "2026-11-03T09:00:05.000Z",
             "parts": [["type": "text", "text": envelope + envelope, "state": "done"]]],
        ]
        return [
            "sessionId": sessionId, "teamId": teamId, "title": "Check the staging cluster", "messages": messages,
            "messagesFirstIndex": 0, "messageCount": messages.count, "transcriptUpdatedAt": "2026-11-03T09:02:00.000Z",
            "isOwner": true, "canManage": true, "readOnly": false, "agentRuntime": "claude-code",
            "runtimeId": "11111111-1111-4111-8111-111111111111", "runtimeLabel": "Preview Codex",
            "runtimeState": [
                "schemaVersion": 2, "epoch": "test", "revision": 3, "state": "idle", "phase": "idle", "label": "Ready",
                "actions": ["send": true, "cancel": false, "reply": false, "steer": false],
            ],
        ]
    }
}
