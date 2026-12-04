import XCTest

/// The line under a chat while its Bots work says what they are doing, as on Desktop (#5831).
/// Offline copies of the shared fixture only; never send a push.
final class ChannelWorkLineUITests: XCTestCase {
    private var live: URL?

    override func tearDown() {
        if let live { try? FileManager.default.removeItem(at: live) }
    }

    func testOneBotSaysItsRunningStep() throws {
        let app = try launch(working: [
            "bot-plain": ["tools": [
                ["id": "t1", "status": "completed", "description": "Collecting merged pull requests"],
                ["id": "t2", "status": "running", "description": "Drafting the  release\nnotes for v2.4"],
            ]],
        ])
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        XCTAssertEqual(line.label, "Release notes is thinking")
        XCTAssertEqual(line.value as? String, "Drafting the release notes for v2.4")
        shot("work-line-one-bot")
    }

    func testOneBotWithoutWordsIsThinking() throws {
        let app = try launch(working: ["bot-plain": ["tools": [["id": "t1", "status": "running", "title": "Bash"]]]])
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        XCTAssertEqual(line.value as? String, "Thinking…")
    }

    func testSeveralBotsAreNamed() throws {
        let app = try launch(working: [
            "bot-plain": ["tools": [["id": "t1", "status": "running", "description": "Drafting the release notes"]]],
            "bot-box": ["tools": [["id": "t2", "status": "running", "description": "Checking the sign-in page"]]],
        ])
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        XCTAssertEqual(line.label, "Release notes and Sign-in helper are working…")
        shot("work-line-two-bots")
    }

    /// Opens the Release notes chat with the given Bots at work in it, each with its runtime state.
    private func launch(working: [String: [String: Any]]) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        let file = fixture.deletingLastPathComponent().appending(path: "work-line-\(UUID().uuidString).json")
        live = file
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let titles = ["bot-plain": "Release notes", "bot-box": "Sign-in helper"]
        let agents = ["bot-plain", "bot-box"].filter { working[$0] != nil }.map {
            ["sessionId": $0, "title": titles[$0]!, "ownerId": "507f1f77bcf86cd799439011", "provider": "codex"]
        }
        responses["GET /agent/conversations/chat-bot-plain/agents"] = ["status": 200, "body": ["agents": agents]]
        let sessionsKey = "GET /agent/conversations"
        var entry = try XCTUnwrap(responses[sessionsKey] as? [String: Any])
        var list = try XCTUnwrap(entry["body"] as? [String: Any])
        var sessions = try XCTUnwrap(list["conversations"] as? [[String: Any]])
        for i in sessions.indices {
            guard let id = sessions[i]["sessionId"] as? String, let extra = working[id] else { continue }
            var state: [String: Any] = ["schemaVersion": 2, "epoch": "work-line-fixture", "revision": 1, "state": "active",
                                        "phase": "working", "channelIds": ["chat-bot-plain"]]
            state.merge(extra) { _, new in new }
            sessions[i]["agentRuntime"] = "codex"
            sessions[i]["runtimeState"] = state
        }
        list["conversations"] = sessions
        entry["body"] = list
        responses[sessionsKey] = entry
        try JSONSerialization.data(withJSONObject: responses).write(to: file, options: .atomic)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": file.path]
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].waitForExistence(timeout: 10))
        return app
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
