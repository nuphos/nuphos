import XCTest

/// "+" makes what its tab lists, and New Group Chat makes a chat with a name and who is in it,
/// as Desktop's dialog: the chat first, then its people and Bots. Offline, on the Bots fixture.
final class NewGroupChatUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let me = "507f1f77bcf86cd799439011"
    private let chat = "chat-new"
    private var live: URL!
    private var sent: URL!
    private var responses: [String: Any] = [:]
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        live = URL.temporaryDirectory.appending(path: "new-group-chat-\(UUID()).json")
        sent = URL.temporaryDirectory.appending(path: "new-group-chat-sent-\(UUID()).jsonl")
        addTeardownBlock { [live, sent] in
            try? FileManager.default.removeItem(at: live!)
            try? FileManager.default.removeItem(at: sent!)
        }
        let mine = ["teamId": team, "messageCount": 1, "createdAt": "2026-11-08T08:00:00Z",
                    "lastActiveAt": "2026-11-08T09:00:00Z", "isOwner": true, "agentRuntime": "claude-code"] as [String: Any]
        set("GET /agent/conversations?bots=true", ["hasMore": false, "conversations": [
            mine.merging(["sessionId": "scribe", "title": "Launch planner", "avatar": "07-ada"]) { $1 },
            mine.merging(["sessionId": "atlas", "title": "Support Lead", "avatar": "02-leonardo"]) { $1 },
        ]])
        set("GET /teams/\(team)/members", ["members": [
            member(me, "Jordan Lee"), member("riley", "Riley Chen"), member("morgan", "Morgan Diaz"), member("casey", "Casey Wong"),
        ]])
        set("GET /agent/conversations/\(chat)", [
            "sessionId": chat, "kind": "channel", "group": true, "title": "Launch review", "messages": [], "messagesFirstIndex": 0,
            "messageCount": 0, "transcriptUpdatedAt": "2026-11-08T09:45:00.000Z", "isOwner": true,
            "canManage": true, "readOnly": false, "activitySeq": 0, "readSeq": 0, "timelineEvents": [],
        ] as [String: Any])
        set("GET /agent/conversations/\(chat)/agents", ["agents": [
            ["sessionId": "scribe", "title": "Launch planner", "ownerId": me, "avatar": "07-ada", "provider": "claude-code"],
        ]])
        set("POST /agent/conversations/\(chat)/read", ["activitySeq": 0, "readSeq": 0])
        set("POST /agent/conversations/\(chat)/participants", ["generalAccess": "none", "participants": [
            ["id": me, "name": "Jordan Lee", "email": "me@example.com", "avatarURL": "", "isOwner": true, "role": "owner"],
            ["id": "riley", "name": "Riley Chen", "email": "riley@example.com", "avatarURL": "", "isOwner": false, "role": "reply"],
        ]])
        set("POST /agent/conversations/\(chat)/agents", ["agents": [
            ["sessionId": "scribe", "title": "Launch planner", "ownerId": me, "avatar": "07-ada", "provider": "claude-code"],
        ]])
        try save()
    }

    /// Tasks: "+" is New Task itself. Bots: New Bot and New Group Chat. Inbox: all three.
    func testPlusOffersWhatItsTabLists() throws {
        launch(page: "agent")
        let newTask = app.buttons["New Task"].firstMatch
        XCTAssertTrue(newTask.waitForExistence(timeout: 15), "Tasks has no New Task")
        XCTAssertTrue(newTask.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        XCTAssertFalse(app.buttons["Create"].exists, "Tasks still has a Create menu")
        newTask.tap()
        XCTAssertTrue(app.navigationBars["New Task"].waitForExistence(timeout: 5), "New Task did not open at once")
        shot("plus-tasks")
        app.navigationBars["New Task"].buttons["Cancel"].tap()

        app.tabBars.buttons["Bots"].tap()
        try openCreate()
        XCTAssertTrue(app.buttons["New Bot"].exists)
        XCTAssertTrue(app.buttons["New Group Chat"].exists)
        XCTAssertFalse(app.buttons["New Task"].exists, "Bots offers New Task")
        shot("plus-bots")
        app.buttons["New Group Chat"].tap()
        XCTAssertTrue(app.navigationBars["New Group Chat"].waitForExistence(timeout: 5))
        app.navigationBars["New Group Chat"].buttons["Cancel"].tap()

        app.tabBars.buttons["Inbox"].tap()
        try openCreate()
        for item in ["New Bot", "New Group Chat", "New Task"] {
            XCTAssertTrue(app.buttons[item].exists, "Inbox offers no \(item)")
        }
        shot("plus-inbox")
    }

    /// Nothing exists until Create; then the chat, its people and its Bots, and the chat opens.
    func testCreatesTheChatWithItsPeopleAndBotsAndOpensIt() throws {
        set("POST /agent/channels", ["sessionId": chat])
        try listNewChat()
        try openSheet()
        XCTAssertTrue(app.staticTexts["Without a name, the chat is called by the people in it."].exists)
        XCTAssertTrue(app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Morgan Diaz")).firstMatch.waitForExistence(timeout: 10),
                      "The team's people did not load")
        XCTAssertFalse(app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Jordan Lee")).firstMatch.exists, "The viewer was offered")
        shot("sheet")
        app.textFields["Name (optional)"].tap()
        app.textFields["Name (optional)"].typeText("Launch review")
        pick("Launch planner")
        pick("Riley Chen")
        shot("picked")
        app.navigationBars["New Group Chat"].buttons["Create"].tap()

        XCTAssertTrue(app.descendants(matching: .any)["chat.empty"].waitForExistence(timeout: 10), "The new chat did not open")
        shot("opened")
        let create = try XCTUnwrap(sentBody("POST /agent/channels"))
        XCTAssertEqual(create["group"] as? Bool, true)
        XCTAssertEqual(create["title"] as? String, "Launch review")
        let invite = try XCTUnwrap(sentBody("POST /agent/conversations/\(chat)/participants"))
        XCTAssertEqual(invite["userIds"] as? [String], ["riley"])
        XCTAssertEqual(invite["grantComputerUse"] as? Bool, false)
        XCTAssertEqual(try sentBody("POST /agent/conversations/\(chat)/agents")?["sessionId"] as? String, "scribe")
        XCTAssertFalse(app.descendants(matching: .any)["channel.notice"].exists, "A notice showed though everyone was added")
    }

    /// A teammate's public Bot is offered with its owner and joins as a Bot, not a person; a private one is never listed (#8130).
    func testAddsATeammatesPublicBot() throws {
        listTeammatesBots()
        set("POST /agent/channels", ["sessionId": chat])
        try listNewChat()
        try openSheet()
        let critic = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Design Critic · Riley Chen")).firstMatch
        XCTAssertTrue(critic.waitForExistence(timeout: 10), "A teammate's public Bot was not offered")
        XCTAssertFalse(app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Diary")).firstMatch.exists, "A teammate's private Bot was offered")
        shot("teammate-bot")
        app.textFields["Name (optional)"].tap()
        app.textFields["Name (optional)"].typeText("Launch review")
        pick("Design Critic · Riley Chen")
        app.navigationBars["New Group Chat"].buttons["Create"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat.empty"].waitForExistence(timeout: 10), "The new chat did not open")
        XCTAssertEqual(try sentBody("POST /agent/conversations/\(chat)/agents")?["sessionId"] as? String, "critic")
        XCTAssertNil(try sentBody("POST /agent/conversations/\(chat)/participants"), "The Bot was invited as a person")
    }

    /// The owner of a teammate's Bot can read the chat without being in it, so picking one says so;
    /// a person or your own Bot brings no such reader (#8208).
    func testSaysTheOwnerOfATeammatesBotCanViewTheChat() throws {
        listTeammatesBots()
        try openSheet()
        let note = app.staticTexts["The Bot’s owner can view this chat."]
        pick("Launch planner")
        pick("Morgan Diaz")
        XCTAssertTrue(row("Design Critic · Riley Chen").waitForExistence(timeout: 10), "A teammate's public Bot was not offered")
        XCTAssertFalse(note.exists, "The note showed for a person and your own Bot")
        pick("Design Critic · Riley Chen")
        XCTAssertTrue(note.waitForExistence(timeout: 5), "Nothing said the Bot's owner can view the chat")
        shot("owner-note")
        row("Design Critic · Riley Chen").tap()
        XCTAssertTrue(note.waitForNonExistence(timeout: 5), "The note stayed after the Bot was unpicked")
        pick("Design Critic · Riley Chen")
        app.searchFields.firstMatch.tap()
        app.searchFields.firstMatch.typeText("Morgan")
        XCTAssertTrue(row("Design Critic · Riley Chen").waitForNonExistence(timeout: 5), "The search did not hide the Bot")
        XCTAssertTrue(note.exists, "Searching hid the note of a Bot that is still picked")
    }

    /// The chat was made but a Bot could not join: it opens anyway and says so.
    func testAPartlyFailedChatOpensAndSaysWhoWasMissed() throws {
        set("POST /agent/channels", ["sessionId": chat])
        // The notice shows as soon as the chat opens, before the chat itself has loaded (#5824).
        var open = try XCTUnwrap(responses["GET /agent/conversations/\(chat)"] as? [String: Any])
        open["delayMs"] = 3000
        responses["GET /agent/conversations/\(chat)"] = open
        set("POST /agent/conversations/\(chat)/agents", ["error": ["message": "Synthetic failure"]], status: 500)
        try listNewChat()
        try openSheet()
        pick("Launch planner")
        app.navigationBars["New Group Chat"].buttons["Create"].tap()
        let notice = app.staticTexts["Some people or Bots couldn’t be added. Add them from Members."]
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "No notice for the Bot that was not added")
        XCTAssertTrue(app.descendants(matching: .any)["chat.empty"].waitForExistence(timeout: 10), "The chat did not open")
        shot("partial")
    }

    /// No chat was made: the sheet stays, with the name and picks, and Create works again.
    func testAFailedCreateKeepsTheNameAndPicks() throws {
        set("POST /agent/channels", ["error": ["message": "The connection was lost."]], status: 503)
        try openSheet()
        app.textFields["Name (optional)"].tap()
        app.textFields["Name (optional)"].typeText("Launch review")
        pick("Launch planner")
        pick("Riley Chen")
        app.navigationBars["New Group Chat"].buttons["Create"].tap()
        let alert = app.alerts["Couldn’t create the group chat"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "Creating failed silently")
        shot("failed")
        alert.buttons["OK"].tap()
        XCTAssertEqual(app.textFields["Name (optional)"].value as? String, "Launch review", "The name was lost")
        XCTAssertTrue(row("Launch planner").isSelected, "The picked Bot was lost")
        XCTAssertTrue(row("Riley Chen").isSelected, "The picked person was lost")

        set("POST /agent/channels", ["sessionId": chat])
        try listNewChat()
        app.navigationBars["New Group Chat"].buttons["Create"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat.empty"].waitForExistence(timeout: 10), "Trying again did not open the chat")
    }

    /// A name past Desktop's 200 characters is cut there, counted in UTF-16 as the server counts:
    /// an emoji is two, and is never split.
    func testTheNameStopsAt200Characters() throws {
        try openSheet()
        let name = app.textFields["Name (optional)"]
        name.tap()
        name.typeText(String(repeating: "a", count: 205))
        XCTAssertEqual((name.value as? String)?.utf16.count, 200)
        name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 200))
        name.typeText(String(repeating: "😀", count: 101))
        XCTAssertEqual((name.value as? String)?.utf16.count, 200, "An emoji name passed the server's limit")
        XCTAssertEqual(name.value as? String, String(repeating: "😀", count: 100))
    }

    /// While the chat is being made the sheet stays, so the chat opens from it and not after a later sheet.
    func testTheSheetStaysWhileCreating() throws {
        set("POST /agent/channels", ["sessionId": chat], delayMs: 4000)
        try listNewChat()
        try openSheet()
        app.navigationBars["New Group Chat"].buttons["Create"].tap()
        let cancel = app.navigationBars["New Group Chat"].buttons["Cancel"]
        XCTAssertFalse(cancel.isEnabled, "Cancel works mid-create")
        app.navigationBars["New Group Chat"].swipeDown(velocity: .fast)
        XCTAssertTrue(app.navigationBars["New Group Chat"].exists, "Swiping down closed the sheet mid-create")
        XCTAssertTrue(app.descendants(matching: .any)["chat.empty"].waitForExistence(timeout: 10), "The new chat did not open")
    }

    /// As on Desktop, a team with nothing on its Bots page starts with a Bot, not a group chat.
    func testNoGroupChatBeforeAnyBot() throws {
        set("GET /agent/conversations?bots=true", ["hasMore": false, "conversations": []])
        set("GET /agent/conversations?kind=channel", ["hasMore": false, "conversations": []])
        launch(page: "inbox")
        try openCreate()
        XCTAssertTrue(app.buttons["New Task"].exists)
        XCTAssertFalse(app.buttons["New Group Chat"].exists, "New Group Chat offered with no Bot")
    }

    /// No teammate and no Bot of one's own: the chat can still be made, for adding people later.
    func testNobodyToAdd() throws {
        set("GET /agent/conversations?bots=true", ["hasMore": false, "conversations": []])
        set("GET /teams/\(team)/members", ["members": [member(me, "Jordan Lee")]])
        try openSheet()
        XCTAssertTrue(app.staticTexts["It’s just you for now"].waitForExistence(timeout: 10), "No empty state")
        XCTAssertTrue(app.navigationBars["New Group Chat"].buttons["Create"].isEnabled)
        shot("nobody")
    }

    /// The people could not be read and the viewer has no Bot, but a teammate's public Bot can still be picked (#8208).
    func testATeammatesBotIsSomebodyToAdd() throws {
        set("GET /agent/conversations?bots=true", ["hasMore": false, "conversations": []])
        set("GET /teams/\(team)/members", ["error": ["message": "Synthetic failure"]], status: 500)
        listTeammatesBots()
        try openSheet()
        XCTAssertTrue(row("Design Critic · Riley Chen").waitForExistence(timeout: 10), "The empty state hid a teammate's public Bot")
        XCTAssertFalse(app.staticTexts["It’s just you for now"].exists)
    }

    // MARK: - Steps

    private func launch(page: String) {
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", page, "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": sent.path]
        app.launch()
    }

    private func openCreate() throws {
        let create = app.buttons["Create"].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 15), "No Create")
        XCTAssertTrue(create.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        create.tap()
        XCTAssertTrue(app.buttons["New Bot"].waitForExistence(timeout: 5), "Create did not open")
    }

    private func openSheet() throws {
        launch(page: "chats")
        try openCreate()
        app.buttons["New Group Chat"].tap()
        XCTAssertTrue(app.navigationBars["New Group Chat"].waitForExistence(timeout: 5), "New Group Chat did not open")
    }

    private func row(_ name: String) -> XCUIElement {
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    private func pick(_ name: String) {
        let row = row(name)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "\(name) was not offered")
        row.tap()
        XCTAssertTrue(row.isSelected, "\(name) was not picked")
    }

    /// The new chat, listed once it is made.
    private func listNewChat() throws {
        var entry = try XCTUnwrap(responses["GET /agent/conversations?kind=channel"] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        var rows = body["conversations"] as? [[String: Any]] ?? []
        rows.append(["sessionId": chat, "teamId": team, "kind": "channel", "group": true, "title": "Launch review", "firstMessage": "",
                     "messageCount": 0, "createdAt": "2026-11-08T10:00:00Z", "lastActiveAt": "2026-11-08T10:00:00Z",
                     "isOwner": true, "readOnly": false, "activitySeq": 0, "readSeq": 0])
        body["conversations"] = rows
        entry["body"] = body
        responses["GET /agent/conversations?kind=channel"] = entry
        try save()
    }

    // MARK: - Fixture

    private func listTeammatesBots() {
        set("GET /agent/team-directory", ["members": [
            ["id": me, "name": "Jordan Lee", "email": "me@example.com", "avatarURL": "", "bots": [
                ["sessionId": "scribe", "name": "Launch planner", "avatar": "07-ada", "public": true],
            ]],
            ["id": "riley", "name": "Riley Chen", "email": "riley@example.com", "avatarURL": "", "bots": [
                ["sessionId": "critic", "name": "Design Critic", "avatar": "09-frida", "public": true],
                ["sessionId": "diary", "name": "Riley’s Diary", "avatar": "04-venus", "public": false],
            ]],
        ]])
    }

    private func set(_ key: String, _ body: Any, status: Int = 200, delayMs: Int? = nil) {
        responses[key] = ["status": status, "body": body].merging(delayMs.map { ["delayMs": $0] } ?? [:]) { $1 }
        try? save()
    }

    private func save() throws { try JSONSerialization.data(withJSONObject: responses).write(to: live) }

    private func member(_ id: String, _ name: String) -> [String: Any] {
        ["id": id, "name": name, "email": "\(id)@example.com", "username": id, "avatarURL": "", "role": "MEMBER"]
    }

    private func sentBody(_ request: String) throws -> [String: Any]? {
        let lines = (try? String(contentsOf: sent, encoding: .utf8))?.split(separator: "\n") ?? []
        return lines.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
            .last { $0["request"] as? String == request }?["body"] as? [String: Any]
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "new-group-chat-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
