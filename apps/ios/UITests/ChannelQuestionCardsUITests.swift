import XCTest

/// Offline: a Bot's chat with an approval and a secret request open among its posts.
/// Each card is a row of its own: none is drawn over a post or another card.
final class ChannelQuestionCardsUITests: XCTestCase {
    private var live: URL!
    private var responses: [String: Any] = [:]
    private var posts: [[String: Any]] = []

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testOpenQuestionsDoNotOverlapThePosts() throws {
        continueAfterFailure = false
        try load()
        setQuestions([merge(at: "2026-11-03T09:30:00Z"), key(at: "2026-11-03T09:35:00Z")])
        let app = launch()
        XCTAssertTrue(app.secureTextFields["Paste the value"].waitForExistence(timeout: 15), "The secret card is not in the Bot's chat")
        XCTAssertTrue(app.staticTexts["Merge the 1.4 release branch?"].exists, "The approval card is not in the Bot's chat")
        sleep(2)
        shot("channel-question-cards")
        assertRowsApart(app, "static")
    }

    /// The questions arrive at the end of the chat while it is read at its newest post.
    func testCardsKeepTheirRowsAsTheChatChangesAtTheBottom() throws {
        try changeTheChat(mid: false)
    }

    /// The questions arrive among the posts while the chat is read further up, as in the report.
    func testCardsKeepTheirRowsAsTheChatChangesMidConversation() throws {
        try changeTheChat(mid: true)
    }

    /// The cards stay in their rows when the app leaves and comes back.
    func testCardsKeepTheirRowsAfterTheAppReturnsAtTheBottom() throws {
        try leaveAndReturn(mid: false, cardsArriveAway: false)
        try leaveAndReturn(mid: false, cardsArriveAway: true)
    }

    func testCardsKeepTheirRowsAfterTheAppReturnsMidConversation() throws {
        try leaveAndReturn(mid: true, cardsArriveAway: false)
        try leaveAndReturn(mid: true, cardsArriveAway: true)
    }

    /// Every change the chat goes through, checked and shot after each:
    /// a. the questions appear late, b. new posts and a reply growing as it streams,
    /// c. one card dismissed here and the other closed elsewhere.
    private func changeTheChat(mid: Bool) throws {
        let tag = mid ? "mid" : "bottom"
        let (app, transcript, asked) = try openTheChat(mid: mid, tag: tag)

        // a. The questions appear while the posts are on screen.
        setQuestions([merge(at: asked.0), key(at: asked.1)])
        XCTAssertTrue(app.secureTextFields["Paste the value"].waitForExistence(timeout: 15), "The secret card did not appear")
        settle("\(tag)-a-cards-appear", app)

        // b. New posts land and a reply grows as it streams while the cards are open.
        posts.append(bot("p10", at: "2026-11-03T11:00:00Z", "Checking the staging service now."))
        writeChat()
        sleep(6)
        settle("\(tag)-b1-post-appended", app)
        for (step, text) in [long(10), long(10) + "\n\n" + long(11)].enumerated() {
            posts[posts.count - 1] = bot("p10", at: "2026-11-03T11:00:00Z", text)
            writeChat(stamp: "2026-11-03T11:0\(step + 1):00Z")
            sleep(6)
            settle("\(tag)-b\(step + 2)-reply-grows", app)
        }

        // c. A card dismissed here leaves at once; one answered elsewhere leaves with the listing.
        let dismisses = app.buttons.matching(NSPredicate(format: "label == 'Dismiss'"))
        for _ in 0..<4 where !dismisses.allElementsBoundByIndex.contains(where: \.isHittable) { transcript.swipeDown() }
        let dismiss = dismisses.allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(dismiss, "No card's Dismiss on screen")
        dismiss?.tap()
        sleep(3)
        settle("\(tag)-c1-card-dismissed", app)
        setQuestions([])
        sleep(6)
        settle("\(tag)-c2-cards-closed", app)
    }

    /// Leaving the app and coming back, with the cards already open or arriving while it is away.
    private func leaveAndReturn(mid: Bool, cardsArriveAway: Bool) throws {
        let tag = "\(mid ? "mid" : "bottom")-\(cardsArriveAway ? "away" : "open")"
        let (app, _, asked) = try openTheChat(mid: mid, tag: tag)
        if !cardsArriveAway {
            setQuestions([merge(at: asked.0), key(at: asked.1)])
            XCTAssertTrue(app.secureTextFields["Paste the value"].waitForExistence(timeout: 15), "The secret card did not appear")
            settle("\(tag)-a-cards-open", app)
        }
        XCUIDevice.shared.press(.home)
        sleep(2)
        if cardsArriveAway { setQuestions([merge(at: asked.0), key(at: asked.1)]) }
        posts.append(bot("p10", at: "2026-11-03T11:00:00Z", long(10)))
        writeChat()
        sleep(6)
        app.activate()
        XCTAssertTrue(app.collectionViews["chat.transcript"].waitForExistence(timeout: 15), "The chat is gone after coming back")
        sleep(2)
        settle("\(tag)-b-back", app)
        sleep(6)
        settle("\(tag)-c-settled", app)
    }

    /// The Bot's chat open on the posts, read at its newest post or up at the posts that ask.
    private func openTheChat(mid: Bool, tag: String) throws -> (XCUIApplication, XCUIElement, (String, String)) {
        // Every step is shot, even after one overlaps.
        continueAfterFailure = true
        try load()
        posts = (0..<8).map { bot("p\($0)", at: "2026-11-03T09:0\($0):00Z", long($0)) }
        if mid {
            posts += [bot("ask-merge", at: "2026-11-03T09:30:30Z", "The 1.4 branch is green. Merging needs your OK, so I opened a card."),
                      bot("ask-key", at: "2026-11-03T09:35:30Z", "The smoke test checks the real staging service and needs a test API key. I opened a card."),
                      bot("p8", at: "2026-11-03T09:40:00Z", long(8)), bot("p9", at: "2026-11-03T09:41:00Z", long(9))]
        }
        let asked = mid ? ("2026-11-03T09:31:00Z", "2026-11-03T09:36:00Z") : ("2026-11-03T10:30:00Z", "2026-11-03T10:35:00Z")
        writeChat()
        setQuestions([])
        let app = launch(waitFor: "Status")
        let transcript = app.collectionViews["chat.transcript"]
        if mid {
            // Read up to the first post that asks, so the chat is off its newest post as in the report.
            let opened = post(app, "Merging needs your OK")
            for _ in 0..<8 where !(opened.exists && opened.isHittable) { transcript.swipeDown() }
            XCTAssertTrue(opened.isHittable, "The posts that ask are not on screen")
        }
        settle("\(tag)-0-before", app)
        return (app, transcript, asked)
    }

    // MARK: - Fixture

    private func load() throws {
        if let live { try? FileManager.default.removeItem(at: live) }
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "question-cards-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let detail = try XCTUnwrap(responses["GET /agent/conversations/chat-release"] as? [String: Any])
        posts = try XCTUnwrap((detail["body"] as? [String: Any])?["messages"] as? [[String: Any]])
        let ok: [String: Any] = ["status": 200, "body": ["ok": true]]
        for id in ["q-merge", "q-key"] {
            responses["POST /agent/conversations/bot-release/decisions/\(id)/resolve"] = ok
        }
        writeChat()
    }

    /// The chat with `posts`, as the probe and the full read both see it.
    private func writeChat(stamp: String? = nil) {
        var detail = responses["GET /agent/conversations/chat-release"] as! [String: Any]
        var body = detail["body"] as! [String: Any]
        body["faces"] = [["id": "bot-release", "name": "Release Lead", "agent": ["avatar": "05"]]]
        body["messages"] = posts
        body["messageCount"] = posts.count
        body["transcriptUpdatedAt"] = stamp ?? (posts.last?["createdAt"] as? String ?? "")
        if posts.count > 7 { body["timelineEvents"] = [] }
        detail["body"] = body
        responses["GET /agent/conversations/chat-release"] = detail
        save()
    }

    private func setQuestions(_ requests: [[String: Any]]) {
        let row: [String: Any] = [
            "sessionId": "bot-release", "teamId": "64b5f1c2e4b0a1d2c3e4f5a6", "title": "Release Lead",
            "firstMessage": "Release Lead", "messageCount": 4, "createdAt": "2026-11-03T08:00:00Z",
            "lastActiveAt": "2026-11-03T09:40:00Z", "isOwner": true, "readOnly": false, "agentRuntime": "claude-code",
            "avatar": "05", "inputRequests": requests]
        responses["GET /agent/conversations?pendingDecision=true"] = ["status": 200, "body": [
            "conversations": requests.isEmpty ? [] : [row], "parents": [], "nextCursor": NSNull(), "hasMore": false]]
        save()
    }

    private func save() {
        try! JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    private func merge(at: String) -> [String: Any] {
        ["id": "q-merge", "category": "approval", "question": "Merge the 1.4 release branch?",
         "body": "CI passed and the reviewer approved.", "options": ["Merge", "Hold off", "Change something first"],
         "askedAt": at, "status": "open"]
    }

    private func key(at: String) -> [String: Any] {
        ["id": "q-key", "category": "credential", "question": "The staging smoke test needs a test API key.",
         "secretName": "STAGING_TEST_KEY", "askedAt": at, "status": "open"]
    }

    private func bot(_ id: String, at: String, _ text: String) -> [String: Any] {
        ["id": id, "role": "user", "parts": [["type": "text", "text": text]], "createdAt": at,
         "metadata": ["version": 1, "sentAt": at, "sourceSessionId": "bot-release",
                      "sender": ["type": "agent", "id": "bot-release", "displayName": "Release Lead", "agentRuntime": "claude-code"]]]
    }

    private func long(_ n: Int) -> String {
        "Status \(n): the release checklist moved on. The build passed its checks, the notes are drafted "
            + "and the screenshots are attached to the review. Next I look at the crash reports from the last day."
    }

    // MARK: - Checks

    private func launch(waitFor text: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        app.staticTexts["release-planning"].firstMatch.tap()
        if let text {
            XCTAssertTrue(post(app, text).waitForExistence(timeout: 15), "The chat did not open")
        }
        return app
    }

    /// A post by its words: its text is a text view, read by value.
    private func post(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS %@ OR (elementType == %d AND value CONTAINS %@)", text, XCUIElement.ElementType.textView.rawValue, text)).firstMatch
    }

    private func settle(_ name: String, _ app: XCUIApplication) {
        sleep(1)
        shot(name)
        assertRowsApart(app, name)
    }

    /// Every row on screen keeps to its own band of the transcript.
    private func assertRowsApart(_ app: XCUIApplication, _ name: String) {
        let transcript = app.collectionViews["chat.transcript"]
        let rows = transcript.cells.allElementsBoundByIndex.map(\.frame)
            .filter { !$0.isEmpty && $0.intersects(app.windows.firstMatch.frame) }
            .sorted { $0.minY < $1.minY }
        XCTAssertGreaterThan(rows.count, 2, "\(name): too few rows on screen to compare")
        for (above, below) in zip(rows, rows.dropFirst()) {
            XCTAssertLessThanOrEqual(above.maxY, below.minY + 1, "\(name): rows overlap: \(above) and \(below)")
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
