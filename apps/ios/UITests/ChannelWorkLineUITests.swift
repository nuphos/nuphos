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

    /// A teammate's Bot is in none of this viewer's lists: the chat's own listing says it is at work, in no words (#8194).
    func testATeammatesBotIsThinking() throws {
        let app = try launch(working: [:], teammates: [[
            "sessionId": "bot-teammate", "title": "Design Critic", "ownerId": "507f1f77bcf86cd799439012", "provider": "codex",
            "runtimeState": ["state": "active", "schemaVersion": 2, "phase": "working", "channelIds": ["chat-bot-plain"]],
        ]])
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "A teammate's working Bot shows no line")
        XCTAssertEqual(line.label, "Design Critic is thinking")
        XCTAssertEqual(line.value as? String, "Thinking…")
        shot("work-line-teammates-bot")
    }

    func testFallbackThinkingShowsWhenSubTaskRuns() throws {
        let app = try launchWithSubTask(attachRunningTaskCard: false)
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        XCTAssertEqual(line.label, "Release notes is thinking")
        XCTAssertEqual(line.value as? String, "Thinking…")
        shot("ios-fallback-thinking-light")
    }

    func testFallbackHiddenWhenIdle() throws {
        let app = try launch(working: [:])
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertFalse(line.waitForExistence(timeout: 3))
        shot("ios-fallback-idle-light")
    }

    func testFallbackSuppressedWhenBottomRunningTaskCardExists() throws {
        let app = try launchWithSubTask(attachRunningTaskCard: true)
        XCTAssertTrue(app.staticTexts["Draft 0.26 notes"].waitForExistence(timeout: 10))
        let line = app.otherElements["channel.workLine"].firstMatch
        XCTAssertFalse(line.waitForExistence(timeout: 3))
        shot("ios-fallback-suppressed-card-light")
    }

    private func launchWithSubTask(attachRunningTaskCard: Bool) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        let file = fixture.deletingLastPathComponent().appending(path: "work-line-fallback-\(UUID().uuidString).json")
        live = file
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let sessionsKey = "GET /agent/conversations"
        var entry = try XCTUnwrap(responses[sessionsKey] as? [String: Any])
        var list = try XCTUnwrap(entry["body"] as? [String: Any])
        var sessions = try XCTUnwrap(list["conversations"] as? [[String: Any]])
        sessions.append([
            "sessionId": "kid-release-notes",
            "teamId": "64b5f1c2e4b0a1d2c3e4f5a6",
            "parentSessionId": "bot-plain",
            "title": "Draft 0.26 notes",
            "firstMessage": "Draft 0.26 release notes",
            "messageCount": 1,
            "createdAt": "2026-11-08T09:39:05Z",
            "lastActiveAt": "2026-11-08T09:39:05Z",
            "isOwner": true,
            "readOnly": false,
            "agentRuntime": "claude-code",
            "runtimeState": [
                "schemaVersion": 2,
                "epoch": "fallback-fixture",
                "revision": 1,
                "state": "active",
                "phase": "working",
            ],
            "activitySeq": 1,
            "readSeq": 1,
        ])
        list["conversations"] = sessions
        entry["body"] = list
        responses[sessionsKey] = entry

        if attachRunningTaskCard {
            let chatKey = "GET /agent/conversations/chat-bot-plain"
            var chatEntry = try XCTUnwrap(responses[chatKey] as? [String: Any])
            var chatBody = try XCTUnwrap(chatEntry["body"] as? [String: Any])
            var messages = try XCTUnwrap(chatBody["messages"] as? [[String: Any]])
            if var last = messages.popLast(), var parts = last["parts"] as? [[String: Any]] {
                parts.append(["type": "entity-ref", "kind": "thread", "id": "kid-release-notes"])
                last["parts"] = parts
                messages.append(last)
            }
            chatBody["messages"] = messages
            chatEntry["body"] = chatBody
            responses[chatKey] = chatEntry
            responses["POST /teams/64b5f1c2e4b0a1d2c3e4f5a6/entity-refs/resolve"] = [
                "status": 200,
                "body": [
                    "refs": [[
                        "kind": "thread",
                        "id": "kid-release-notes",
                        "accessible": true,
                        "title": "Draft 0.26 notes",
                        "status": "running",
                        "bot": false,
                        "agentRuntime": "claude-code",
                    ]],
                ],
            ]
        }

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

    /// Opens the Release notes chat with the given Bots at work in it, each with its runtime state.
    /// `teammates` are Bots only the chat's listing knows.
    private func launch(working: [String: [String: Any]], teammates: [[String: Any]] = []) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        let file = fixture.deletingLastPathComponent().appending(path: "work-line-\(UUID().uuidString).json")
        live = file
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let titles = ["bot-plain": "Release notes", "bot-box": "Sign-in helper"]
        let agents: [[String: Any]] = teammates + ["bot-plain", "bot-box"].filter { working[$0] != nil }.map { id -> [String: Any] in
            ["sessionId": id, "title": titles[id]!, "ownerId": "507f1f77bcf86cd799439011", "provider": "codex"]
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
