import XCTest

/// Opening a Bot never makes a second 1:1 chat when one exists, and an empty 1:1 points to the
/// Bot's Task where its earlier work is (#6061). Uses a copy of the channel fixture.
final class BotChannelLookupUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private var live: URL!
    private var responses: [String: Any] = [:]
    private var app: XCUIApplication!
    private var botName = "Ada"
    private var typeSize: String?

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "bot-lookup-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /teams/\(Self.team)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [[
            "id": "11111111-1111-4111-8111-111111111111", "provider": "claude-code", "label": "Preview Claude",
            "status": "active", "kind": "development",
        ]]]]
        responses["GET /agent/conversations?bots=true"] = Self.listing([Self.bot])
        // Opening the Bot must not make a chat: making one fails loudly.
        responses["POST /agent/channels"] = ["status": 500, "body": ["error": ["message": "A second chat was made"]]]
        responses["GET /agent/conversations/chat-ada/agents"] = ["status": 200, "body": ["agents": [
            ["sessionId": "bot-ada", "title": "Ada", "ownerId": "507f1f77bcf86cd799439011"],
        ]]]
        responses["POST /agent/conversations/chat-ada/read"] = ["status": 200, "body": ["activitySeq": 0, "readSeq": 0]]
        responses["GET /agent/conversations/bot-ada"] = ["status": 200, "body": [
            "sessionId": "bot-ada", "title": "Ada", "messages": [Self.message("earlier-work", text: "Earlier work in the Task", role: "user")],
            "messagesFirstIndex": 0, "messageCount": 1, "transcriptUpdatedAt": "2026-11-09T09:00:00.000Z", "isOwner": true,
            "canManage": true, "readOnly": false, "activitySeq": 0, "readSeq": 0, "timelineEvents": [],
        ] as [String: Any]]
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    /// The Bot's chat is on the second page of the chat list: it opens, none is made.
    func testBotWhoseChatIsOnALaterPageOpensIt() throws {
        let first = try XCTUnwrap((responses["GET /agent/conversations?kind=channel"] as? [String: Any])?["body"] as? [String: Any])
        var page = first
        page["hasMore"] = true
        page["nextCursor"] = "page-2"
        // The query key `kind=channel` would win over `cursor=page-2`, so the pages are keyed by scope and cursor.
        responses["GET /agent/conversations?kind=channel"] = nil
        responses["GET /agent/conversations?scope=mine"] = ["status": 200, "body": page]
        responses["GET /agent/conversations?scope=shared"] = Self.listing([])
        responses["GET /agent/conversations?cursor=page-2"] = Self.listing([Self.chat(messages: 1)])
        responses["GET /agent/conversations/chat-ada"] = ["status": 200, "body": Self.detail(
            messages: [Self.message("post-1", text: "Ada's earlier chat message", role: "user")])]
        try write()
        launch()
        let row = app.staticTexts[botName].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(label("earlier chat message").waitForExistence(timeout: 10),
                      "The Bot's existing chat did not open")
        XCTAssertFalse(app.alerts.firstMatch.exists, "A second chat was made")
        XCTAssertFalse(app.otherElements["chat.empty"].exists, "An empty chat opened")
    }

    /// An empty 1:1 of a Bot that has history points to the Bot's Task.
    func testEmptyBotChatPointsToTheBotsTask() throws {
        try edit("GET /agent/conversations?kind=channel") { $0.append(Self.chat(messages: 0)) }
        responses["GET /agent/conversations/chat-ada"] = ["status": 200, "body": Self.detail(messages: [])]
        try write()
        launch()
        let row = app.staticTexts[botName].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.otherElements["chat.empty"].waitForExistence(timeout: 10))
        let history = app.buttons["chat.empty.history"]
        XCTAssertTrue(history.waitForExistence(timeout: 5), "No way to the Bot's earlier history")
        shot("empty-chat-with-history-entry")
        history.tap()
        XCTAssertTrue(label("Earlier work in the Task").waitForExistence(timeout: 10),
                      "The Bot's Task did not open")
    }

    /// A long Bot name at a large text size wraps; the entry stays one tappable row with its chevron on screen.
    func testHistoryEntryWithLongNameAtLargeTextKeepsItsChevron() throws {
        botName = "Ada Lovelace, Analytical Engine Assistant"
        typeSize = "UICTContentSizeCategoryAccessibilityL"
        try edit("GET /agent/conversations?kind=channel") { $0.append(Self.chat(messages: 0)) }
        responses["GET /agent/conversations/chat-ada"] = ["status": 200, "body": Self.detail(messages: [])]
        try write()
        launch()
        let row = app.staticTexts[botName].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        let history = app.buttons["chat.empty.history"]
        XCTAssertTrue(history.waitForExistence(timeout: 10), "No way to the Bot's earlier history")
        shot("empty-chat-history-entry-long-name-large-text")
        XCTAssertGreaterThanOrEqual(history.frame.height, 44)
        XCTAssertLessThanOrEqual(history.frame.maxX, app.windows.firstMatch.frame.maxX, "The entry runs off screen")
    }

    // MARK: - Fixture

    private func label(_ text: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func launch() {
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        if let typeSize { app.launchArguments += ["-UIPreferredContentSizeCategoryName", typeSize] }
        app.launch()
    }

    private static var bot: [String: Any] {
        ["sessionId": "bot-ada", "teamId": team, "title": "Ada", "firstMessage": "", "messageCount": 1921,
         "createdAt": "2026-11-06T03:20:34Z", "lastActiveAt": "2026-12-05T02:00:57Z",
         "isOwner": true, "readOnly": false, "agentRuntime": "claude-code", "avatar": "02-leonardo"]
    }

    private static func chat(messages: Int) -> [String: Any] {
        ["sessionId": "chat-ada", "teamId": team, "kind": "channel", "title": "Ada", "firstMessage": "",
         "messageCount": messages, "createdAt": "2026-11-08T08:00:00Z", "lastActiveAt": "2026-11-08T09:59:00Z",
         "isOwner": true, "readOnly": false, "activitySeq": 0, "readSeq": 0, "botId": "bot-ada",
         "faces": [["id": "bot-ada", "name": "Ada", "agent": ["avatar": "02-leonardo", "provider": "claude-code"]]]]
    }

    private static func detail(messages: [[String: Any]]) -> [String: Any] {
        ["sessionId": "chat-ada", "kind": "channel", "title": "Ada", "messages": messages, "messagesFirstIndex": 0,
         "messageCount": messages.count, "transcriptUpdatedAt": "2026-11-08T09:45:00.000Z", "isOwner": true,
         "canManage": true, "readOnly": false, "activitySeq": 0, "readSeq": 0, "timelineEvents": [], "botId": "bot-ada",
         "faces": [["id": "bot-ada", "name": "Ada", "agent": ["avatar": "02-leonardo", "provider": "claude-code"]]]]
    }

    private static func message(_ id: String, text: String, role: String) -> [String: Any] {
        ["id": id, "role": role, "parts": [["type": "text", "text": text]],
         "metadata": ["version": 1, "sender": ["type": "user", "id": "5f1b2c3d4e5f60718293a4b5", "displayName": "Diana Prince", "avatarURL": ""],
                      "sentAt": "2026-11-08T09:20:00.000Z"],
         "createdAt": "2026-11-08T09:20:00.000Z"]
    }

    private static func listing(_ rows: [[String: Any]]) -> [String: Any] {
        ["status": 200, "body": ["conversations": rows, "nextCursor": NSNull(), "hasMore": false]]
    }

    private func edit(_ key: String, _ change: (inout [[String: Any]]) -> Void) throws {
        var entry = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        var rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
        change(&rows)
        body["conversations"] = rows
        entry["body"] = body
        responses[key] = entry
    }

    private func write() throws {
        let data = try JSONSerialization.data(withJSONObject: responses)
        let named = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\"Ada\"", with: "\"\(botName)\"")
        try Data(named.utf8).write(to: live, options: .atomic)
    }
}
