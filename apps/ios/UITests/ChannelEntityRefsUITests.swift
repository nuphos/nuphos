import XCTest

/// Synthetic offline chat posts; no provider or customer account is used.
/// The Nuphos objects a post names (#6602): cards under the post, chips in its
/// text, each opening where it lives, and one the viewer cannot see saying nothing about it.
final class ChannelEntityRefsUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"

    func testEntityRefsInLightAppearance() throws { try check("Light") }
    func testEntityRefsInDarkAppearance() throws { try check("Dark") }

    /// A Trigger opened from a post shows its details once; Back leaves them for the list.
    func testBackFromATriggerOpenedByAPostStaysOnTheList() throws {
        let app = XCUIApplication()
        let live = try fixture()
        defer { try? FileManager.default.removeItem(at: live) }
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-open-links",
            "https://nuphos.ai/teams/\(team)/agent/chat-release"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let card = app.buttons["entity.trigger.trigger-nightly"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 15))
        card.tap()
        let instruction = app.staticTexts["trigger-instruction"].firstMatch
        XCTAssertTrue(instruction.waitForExistence(timeout: 10))
        keep(app.screenshot(), "trigger-details-before-back")
        app.navigationBars.buttons["Triggers"].firstMatch.tap()
        XCTAssertTrue(app.buttons["trigger-row-trigger-nightly"].waitForExistence(timeout: 5))
        XCTAssertFalse(instruction.waitForExistence(timeout: 3), "The details reopened after Back")
        keep(app.screenshot(), "trigger-list-after-back")
    }

    private func check(_ style: String) throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let live = try fixture()
        defer { try? FileManager.default.removeItem(at: live) }
        XCUIDevice.shared.appearance = style == "Dark" ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "agent", "-open-links",
            "https://nuphos.ai/teams/\(team)/agent/chat-release"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let todo = app.buttons["entity.todo.todo-notes"]
        XCTAssertTrue(todo.waitForExistence(timeout: 15))
        sleep(2)
        keep(app.screenshot(), "entity-refs-\(style.lowercased())")
        continueAfterFailure = true

        // Read and drawn: a done to-do, a running Bot, a paused schedule, and one the viewer cannot see.
        XCTAssertTrue(app.descendants(matching: .any)["Item unavailable"].exists)
        XCTAssertTrue(app.buttons["entity.thread.agent-ops"].exists, "a Bot's card opens its chat")
        // The fourth and fifth wait behind "+2 more", which lists all five.
        XCTAssertFalse(app.buttons["entity.thread.task-build"].exists)
        app.buttons["entity.more"].tap()
        XCTAssertTrue(app.navigationBars["Items"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["entity.thread.task-build"].waitForExistence(timeout: 5))
        sleep(1)
        keep(app.screenshot(), "entity-more-\(style.lowercased())")
        app.navigationBars["Items"].buttons["Done"].tap()

        // An open Inbox card answers in its sheet.
        let decision = app.buttons["entity.decision.call-signoff"]
        XCTAssertTrue(decision.waitForExistence(timeout: 5))
        decision.tap()
        XCTAssertTrue(app.buttons["Ship it"].waitForExistence(timeout: 10), "The open question did not show to answer")
        XCTAssertTrue(app.buttons["entity.openTask"].exists)
        sleep(1)
        keep(app.screenshot(), "entity-inbox-\(style.lowercased())")
    }

    private func fixture() throws -> URL {
        let file = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-release"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["messages"] = [
            post("p1", text: "Morning! Can someone check the release today?", sender: person),
            post("p2", text: "On it. I added [Ship the 0.25 release notes](nuphos://todo/todo-notes), asked "
                + "[Release ops](nuphos://thread/agent-ops) to watch the build, and paused "
                + "[Nightly build check](nuphos://trigger/trigger-nightly). It needs "
                + "[your sign-off on the 0.25 release](nuphos://decision/call-signoff) first.",
                 refs: ["todo/todo-notes", "thread/agent-ops", "trigger/trigger-nightly"]),
            post("p3", text: "This one was removed: [Old checklist](nuphos://todo/todo-gone).", refs: ["todo/todo-gone"]),
            post("p4", text: "Everything for the release:",
                 refs: ["decision/call-signoff", "todo/todo-done", "trigger/trigger-nightly", "thread/task-build", "todo/todo-notes"]),
        ]
        body["messageCount"] = 4
        body["timelineEvents"] = []
        detail["body"] = body
        responses["GET /agent/conversations/chat-release"] = detail
        responses["POST /teams/\(team)/entity-refs/resolve"] = ["status": 200, "body": ["refs": entities]]
        responses["GET /agent/triggers"] = ["status": 200, "body": [[
            "id": "trigger-nightly", "name": "Nightly build check", "enabled": false, "triggerType": "cron",
            "cronExpression": "0 2 * * *", "scheduleDescription": "Every day at 02:00", "canManage": true,
            "messageTemplate": "Check last night's build and post the result here."]]]
        responses["GET /agent/conversations?pendingDecision=true"] = ["status": 200, "body": ["conversations": [[
            "sessionId": "task-signoff", "teamId": team, "title": "Prepare the 0.25 release", "firstMessage": "Prepare the release",
            "messageCount": 2, "createdAt": "2026-11-03T08:00:00Z", "lastActiveAt": "2026-11-03T09:40:00Z",
            "isOwner": true, "readOnly": false, "agentRuntime": "codex",
            "inputRequests": [["id": "call-signoff", "question": "Sign off on the 0.25 release?",
                               "options": ["Ship it", "Hold"], "category": "approval", "askedAt": "2026-11-03T09:30:00Z", "status": "open"]],
        ]], "parents": [], "nextCursor": NSNull(), "hasMore": false]]
        let live = FileManager.default.temporaryDirectory.appending(path: "entity-refs-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        return live
    }

    private var entities: [[String: Any]] {
        [
            ["kind": "todo", "id": "todo-notes", "accessible": true, "title": "Ship the 0.25 release notes", "status": "open",
             "dueAt": "2026-11-01T17:00:00.000Z", "target": ["sessionId": "agent-ops"]],
            ["kind": "todo", "id": "todo-done", "accessible": true, "title": "Update the screenshots", "status": "done",
             "doneAt": "2026-11-02T10:00:00.000Z", "target": ["sessionId": "agent-ops"]],
            ["kind": "thread", "id": "agent-ops", "accessible": true, "title": "Release ops", "status": "running",
             "bot": true, "agentRuntime": "codex", "target": ["sessionId": "agent-ops"]],
            ["kind": "thread", "id": "task-build", "accessible": true, "title": "Build 0.25 for TestFlight", "status": "idle",
             "bot": false, "agentRuntime": "codex", "target": ["sessionId": "task-build"]],
            ["kind": "trigger", "id": "trigger-nightly", "accessible": true, "title": "Nightly build check", "status": "paused",
             "scheduleLabel": "Every day at 02:00", "target": ["sessionId": "agent-ops"]],
            ["kind": "decision", "id": "call-signoff", "accessible": true, "title": "Sign off on the 0.25 release?",
             "status": "pending", "target": ["sessionId": "task-signoff"]],
            ["kind": "todo", "id": "todo-gone", "accessible": false],
        ]
    }

    private let person: [String: Any] = ["type": "user", "id": "5f1b2c3d4e5f60718293a4b5", "displayName": "Diana Prince"]

    private func post(_ id: String, text: String, sender: [String: Any]? = nil, refs: [String] = []) -> [String: Any] {
        let sender = sender ?? ["type": "agent", "id": "agent-ops", "displayName": "Release ops", "agentRuntime": "codex"]
        var metadata: [String: Any] = ["version": 1, "sender": sender, "sentAt": "2026-11-03T09:23:00.000Z"]
        if sender["type"] as? String == "agent" { metadata["sourceSessionId"] = sender["id"] }
        let parts: [[String: Any]] = [["type": "text", "text": text]] + refs.map { ref in
            let split = ref.split(separator: "/").map(String.init)
            return ["type": "entity-ref", "kind": split[0], "id": split[1]]
        }
        return ["id": id, "role": "user", "parts": parts, "metadata": metadata, "createdAt": "2026-11-03T09:23:00.000Z"]
    }

    private func keep(_ screenshot: XCUIScreenshot, _ name: String) {
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
