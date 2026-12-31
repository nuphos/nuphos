import XCTest

/// The Inbox lists the chats where someone @mentioned the viewer above the open questions, and a
/// tap opens the chat. Uses a copy of the offline chats fixture, rewritten while the app runs.
final class InboxMentionsUITests: XCTestCase {
    private var live: URL!
    /// What the app sent, one JSON line per request with a body.
    private var sent: URL!
    private var responses: [String: Any] = [:]
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "mentions-live-\(UUID().uuidString).json")
        sent = FileManager.default.temporaryDirectory.appending(path: "mentions-sent-\(UUID().uuidString).jsonl")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: sent)
    }

    /// A mention with no open question is listed instead of "You're all caught up", opens its
    /// chat, and leaves with its badge once the server drops it. An invite is not listed.
    func testAMentionIsListedOpensItsChatAndLeaves() throws {
        try serve(questions: [], mentions: [mention, invite])
        openInbox()
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The mention is not listed")
        XCTAssertTrue(row.label.contains("Maya Chen"), row.label)
        XCTAssertTrue(row.label.contains("in design-review"), row.label)
        XCTAssertTrue(row.label.contains("can you check the new colors?"), row.label)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "inbox.mention").count, 1, "The invite is listed")
        XCTAssertFalse(empty.exists, "Says caught up over a mention")
        XCTAssertTrue(badge.contains("1"), "Inbox tab: \(badge)")
        shot("inbox-mentions-only")

        row.tap()
        XCTAssertTrue(app.navigationBars.staticTexts["design-review"].firstMatch.waitForExistence(timeout: 10)
            || app.staticTexts["design-review"].firstMatch.waitForExistence(timeout: 5), "The chat did not open")
        shot("inbox-mention-opened")

        // The server drops it while the chat is open; the Inbox is read every fifteen seconds.
        try serve(questions: [], mentions: [])
        let tab = app.tabBars.buttons["Inbox"].firstMatch
        if !(tab.exists && tab.isHittable) { app.navigationBars.buttons["BackButton"].firstMatch.tap() }
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        XCTAssertTrue(empty.waitForExistence(timeout: 30), "Not caught up without mentions")
        XCTAssertFalse(row.exists)
        XCTAssertFalse(badge.contains("1"), "Inbox tab: \(badge)")
        shot("inbox-mention-left")
    }

    /// The newest three are listed, and the rest open in place.
    func testMoreThanThreeMentionsOpenInPlace() throws {
        let others = (1...4).map { index in
            mention.merging(["channelId": "chat-\(index)", "title": "review-\(index)"]) { $1 }
        }
        try serve(questions: [question], mentions: [mention] + others)
        openInbox()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        let rows = app.descendants(matching: .any).matching(identifier: "inbox.mention")
        XCTAssertEqual(rows.count, 3)
        let more = app.buttons["inbox.mentions.more"].firstMatch
        XCTAssertEqual(more.label, "Show 2 more")
        shot("inbox-mentions-three")
        more.tap()
        XCTAssertTrue(more.waitForNonExistence(timeout: 5))
        XCTAssertEqual(rows.count, 5)
        shot("inbox-mentions-all")
    }

    /// A tap opens the chat at the message, older than what a chat first reads. The chat stays
    /// unread there, and is read once its newest post is on screen.
    func testATapGoesToAnOlderMessage() throws {
        try serveLongChat()
        openInbox()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(older.waitForExistence(timeout: 20), "The older message was not loaded")
        XCTAssertTrue(inView(older), "Not in view: \(older.frame)")
        shot("inbox-mention-older-message")
        // Longer than one 4 s read of the chat, which would mark it too.
        sleep(6)
        XCTAssertEqual(reads, 0, "Read before its newest post was on screen")
        XCTAssertTrue(inView(older), "The chat moved: \(older.frame)")

        app.buttons["chat.latest"].firstMatch.tap()
        XCTAssertTrue(newest.waitForExistence(timeout: 10), "Not at the newest post")
        XCTAssertTrue(waitForRead(), "Not read at its newest post")
        shot("inbox-mention-read-to-newest")
    }

    /// A later mention in the same chat, opened right after the first: the chat goes to that one and stays unread again.
    func testTwoMentionsInOneChatEachOpenAtTheirMessage() throws {
        try serveLongChat()
        openInbox()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(older.waitForExistence(timeout: 20), "The first message was not loaded")
        XCTAssertTrue(inView(older), "Not in view: \(older.frame)")

        try serveLongChat(mentionAt: 150)
        let tab = app.tabBars.buttons["Inbox"].firstMatch
        if !(tab.exists && tab.isHittable) { app.navigationBars.buttons["BackButton"].firstMatch.tap() }
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        // The Inbox is read every fifteen seconds.
        let next = app.descendants(matching: .any).matching(identifier: "inbox.mention")
            .matching(NSPredicate(format: "label CONTAINS %@", "and the new icons?")).firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 30), "The second mention is not listed")
        next.tap()
        let second = post("and the new icons?")
        XCTAssertTrue(second.waitForExistence(timeout: 20), "The second message was not loaded")
        XCTAssertTrue(inView(second), "Not in view: \(second.frame)")
        sleep(6)
        XCTAssertEqual(reads, 0, "Read before its newest post was on screen")
        XCTAssertTrue(inView(second), "The chat moved: \(second.frame)")

        app.buttons["chat.latest"].firstMatch.tap()
        XCTAssertTrue(newest.waitForExistence(timeout: 10), "Not at the newest post")
        XCTAssertTrue(waitForRead(), "Not read at its newest post")
    }

    /// Going back before the message loads forgets it: opened from Bots next, the chat is at its newest post.
    func testAChatLeftBeforeItsMessageLoadsOpensAtTheNewest() throws {
        try serveLongChat(olderDelay: 5_000)
        openInbox()
        try XCTSkipUnless(app.windows.firstMatch.horizontalSizeClass == .compact, "The list stays beside the chat")
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let back = app.navigationBars.buttons["BackButton"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        XCTAssertTrue(app.tabBars.buttons["Bots"].firstMatch.waitForExistence(timeout: 10))
        app.tabBars.buttons["Bots"].firstMatch.tap()
        let chat = app.staticTexts["design-review"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 10))
        chat.tap()
        XCTAssertTrue(newest.waitForExistence(timeout: 20), "Not at the newest post")
        sleep(7)
        XCTAssertTrue(inView(newest), "Went to the message it was left at")
        XCTAssertTrue(waitForRead(), "Opened as usual, it is not read")
    }

    private var older: XCUIElement { post("can you check the new colors?") }
    private var newest: XCUIElement { post("Review note 400") }

    private func post(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func inView(_ element: XCUIElement) -> Bool {
        guard element.exists else { return false }
        let shown = app.descendants(matching: .any).matching(identifier: "chat.transcript").firstMatch.frame
        return shown.contains(CGPoint(x: element.frame.midX, y: element.frame.midY))
    }

    /// How many times the app marked the chat read.
    private var reads: Int {
        let log = (try? String(contentsOf: sent, encoding: .utf8)) ?? ""
        return log.split(separator: "\n").filter {
            let line = try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
            return line?["request"] as? String == "POST /agent/conversations/chat-design/read"
        }.count
    }

    private func waitForRead() -> Bool {
        let deadline = Date.now.addingTimeInterval(15)
        while reads == 0, Date.now < deadline { usleep(200_000) }
        return reads > 0
    }

    /// An unread chat of 400 posts that mentions the viewer at the 100th and the 150th, past what a chat first reads.
    private func serveLongChat(mentionAt: Int = 100, olderDelay: Int? = nil) throws {
        let asked = [100: "@Ana can you check the new colors?", 150: "@Ana and the new icons?"]
        let posts = (1...400).map { index -> [String: Any] in
            ["id": "p\(index)", "role": "user", "createdAt": "2026-11-03T09:20:00.000Z",
             "metadata": ["version": 1, "sender": ["type": "user", "id": "maya", "displayName": "Maya Chen"], "sentAt": "2026-11-03T09:20:00.000Z"],
             "parts": [["type": "text", "text": asked[index] ?? "Review note \(index)"]]]
        }
        let path = "GET /agent/conversations/chat-design"
        let chat = try XCTUnwrap((responses[path] as? [String: Any])?["body"] as? [String: Any])
        func read(_ count: Int) -> [String: Any] {
            ["status": 200, "body": chat.merging(["messages": Array(posts.suffix(count)), "messagesFirstIndex": posts.count - min(count, posts.count),
                                                   "messageCount": posts.count, "activitySeq": 3, "readSeq": 1]) { $1 }]
        }
        responses[path] = read(200)
        responses["\(path)?tail=1"] = read(1)
        responses["\(path)?tail=1000"] = read(1_000).merging(olderDelay.map { ["delayMs": $0] } ?? [:]) { $1 }
        responses["POST /agent/conversations/chat-design/read"] = ["status": 200, "body": ["activitySeq": 3, "readSeq": 3]]
        try serve(questions: [], mentions: [mention.merging(["messageId": "p\(mentionAt)", "text": asked[mentionAt] ?? ""]) { $1 }])
    }

    /// Mentions sit above the questions; when they cannot be read, the questions still show.
    func testMentionsNeverHoldBackTheQuestions() throws {
        try serve(questions: [question], mentions: [mention])
        openInbox()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        let asked = app.descendants(matching: .any).matching(identifier: "inbox.row").firstMatch
        XCTAssertTrue(asked.waitForExistence(timeout: 10))
        XCTAssertLessThan(row.frame.minY, asked.frame.minY)
        shot("inbox-mentions-and-questions")

        app.terminate()
        // As a backend without the route answers.
        responses["GET /agent/channels/mentions"] = ["status": 404, "body": ["error": ["message": "Not found"]]]
        try write()
        openInbox()
        XCTAssertTrue(asked.waitForExistence(timeout: 20), "The questions wait for the mentions")
        XCTAssertFalse(row.exists)
    }

    /// A new question shows while the mentions are still being read.
    func testSlowMentionsDoNotDelayANewQuestion() throws {
        try serve(questions: [question], mentions: [mention], delay: 90_000)
        openInbox()
        let asked = app.descendants(matching: .any).matching(identifier: "inbox.row")
        XCTAssertTrue(asked.firstMatch.waitForExistence(timeout: 20))

        let second = question.merging(["sessionId": "agent-docs", "title": "Docs", "firstMessage": "Docs", "inputRequests": [
            ["id": "q-docs", "category": "approval", "question": "Publish the guide?", "options": ["Publish", "Wait"],
             "askedAt": "2026-11-03T09:41:00Z", "status": "open"]]]) { $1 }
        try serve(questions: [question, second], mentions: [mention], delay: 90_000)
        XCTAssertTrue(asked.element(boundBy: 1).waitForExistence(timeout: 40), "The new question waits for the mentions")
        XCTAssertFalse(row.exists, "The mentions were read before the question showed")
    }

    /// "You're all caught up" waits for the first read of the mentions to end, even when it fails.
    func testCaughtUpWaitsForTheMentions() throws {
        try serve(questions: [], mentions: [mention.merging(["text": "**@Ana** can you check the `new` colors?"]) { $1 }], delay: 12_000)
        openInbox()
        XCTAssertFalse(empty.waitForExistence(timeout: 6), "Caught up before the mentions were read")
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertTrue(row.label.contains("@Ana can you check the new colors?"), row.label)

        app.terminate()
        responses["GET /agent/channels/mentions"] = ["status": 500, "body": ["error": ["message": "Synthetic failure"]]]
        try write()
        openInbox()
        XCTAssertTrue(empty.waitForExistence(timeout: 20), "Not caught up after the mentions failed")
    }

    private var row: XCUIElement { app.descendants(matching: .any).matching(identifier: "inbox.mention").firstMatch }
    /// What the Inbox tab says it holds.
    private var badge: String { "\(app.tabBars.buttons["Inbox"].firstMatch.value ?? "")" }
    private var empty: XCUIElement { app.staticTexts["You're all caught up"].firstMatch }

    private func openInbox() {
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": sent.path]
        app.launch()
        let tab = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 10), "No Inbox tab")
        tab.tap()
    }

    // MARK: - Fixture

    private let mention: [String: Any] = [
        "channelId": "chat-design", "kind": "channel", "title": "design-review", "messageId": "m-1",
        "at": "2026-11-03T09:35:00Z", "invited": false,
        "sender": ["type": "user", "id": "maya", "name": "Maya Chen"], "text": "@Ana can you check the new colors?"]
    private let invite: [String: Any] = [
        "channelId": "chat-release", "kind": "channel", "title": "release-planning", "messageId": "invite-1",
        "at": "2026-11-03T09:30:00Z", "invited": true,
        "sender": ["type": "user", "id": "maya", "name": "Maya Chen"], "text": ""]
    private let question: [String: Any] = [
        "sessionId": "agent-ops", "teamId": "64b5f1c2e4b0a1d2c3e4f5a6", "title": "Release ops", "firstMessage": "Release ops",
        "messageCount": 4, "createdAt": "2026-11-03T08:00:00Z", "lastActiveAt": "2026-11-03T09:40:00Z",
        "isOwner": true, "readOnly": false, "agentRuntime": "claude-code",
        "inputRequests": [["id": "q-deploy", "category": "approval", "question": "Roll out 1.4 to production?",
                           "options": ["Ship it", "Wait for QA"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"]]]

    private func serve(questions: [[String: Any]], mentions: [[String: Any]], delay: Int = 0) throws {
        responses["GET /agent/conversations?pendingDecision=true"] = ["status": 200, "body": [
            "conversations": questions, "parents": [], "nextCursor": NSNull(), "hasMore": false]]
        responses["GET /agent/channels/mentions"] = ["status": 200, "body": ["mentions": mentions], "delayMs": delay]
        try write()
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    /// Also saved to `NUPHOS_SHOTS` when the run sets it.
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
