import XCTest

/// Synthetic offline chat: a Bot's post carries a report, which opens in place (#9029).
final class ChannelArtifactUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"

    func testAPostsReportInLightAppearance() throws { try check("Light") }
    func testAPostsReportInDarkAppearance() throws { try check("Dark") }

    private func check(_ style: String) throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let live = try fixture()
        defer { try? FileManager.default.removeItem(at: live) }
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-open-links",
            "https://nuphos.ai/teams/\(team)/agent/chat-release",
            // The app's own theme setting: the CI simulator ignores a system appearance change.
            "-appTheme", style.lowercased()]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let card = app.descendants(matching: .any).matching(identifier: "artifact.card").firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 60), "The post has no artifact card")
        sleep(2)
        keep("channel-artifact-card-\(style.lowercased())")
        card.tap()
        XCTAssertTrue(app.staticTexts["p95 fell from 420 ms to 180 ms."].waitForExistence(timeout: 30),
            "The report's page did not draw")
        sleep(1)
        keep("channel-artifact-open-\(style.lowercased())")
    }

    private func fixture() throws -> URL {
        let file = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-release"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        let report: [String: Any] = [
            "type": "tool-render_artifact", "toolCallId": "call-1", "state": "output-available",
            "input": ["artifactId": "latency-report", "title": "Latency report", "kind": "html",
                "content": "<h1>Latency report</h1><p>p95 fell from 420 ms to 180 ms.</p>"]]
        body["messages"] = [[
            "id": "p1", "role": "user", "createdAt": "2026-11-03T09:23:00.000Z",
            "parts": [["type": "text", "text": "The latency report is ready (example data)."], report],
            "metadata": ["version": 1, "sentAt": "2026-11-03T09:23:00.000Z", "sourceSessionId": "agent-ops",
                "sender": ["type": "agent", "id": "agent-ops", "displayName": "Release ops", "agentRuntime": "codex"]],
        ]]
        body["messageCount"] = 1
        body["timelineEvents"] = []
        detail["body"] = body
        responses["GET /agent/conversations/chat-release"] = detail
        // No Bot in a turn: its animated "Thinking…" line keeps the app from ever going idle.
        responses["GET /agent/conversations/chat-release/agents"] = ["status": 200, "body": ["agents": [String]()]]
        let live = FileManager.default.temporaryDirectory.appending(path: "artifact-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        return live
    }

    private func keep(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
