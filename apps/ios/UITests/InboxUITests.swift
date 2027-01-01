import XCTest

/// The Inbox lists the open questions of every conversation, badges their
/// count on the native tab, and answers one from its card. Uses a copy of the
/// offline chats fixture, rewritten while the app runs.
final class InboxUITests: XCTestCase {
    private let pending = "GET /agent/conversations?pendingDecision=true"
    private var live: URL!
    /// What the app sent, one JSON line per request with a body (`NUPHOS_PREVIEW_REQUESTS`).
    private var sent: URL!
    private var responses: [String: Any] = [:]
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "inbox-live-\(UUID().uuidString).json")
        // Outside the repository: the app may still send something after the test removes it.
        sent = FileManager.default.temporaryDirectory.appending(path: "inbox-sent-\(UUID().uuidString).jsonl")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["POST /agent/chat"] = ["status": 200, "body": [:], "headers": ["Content-Type": "text/event-stream"]]
        // An answer goes to the answer API; no message is sent.
        for (session, request) in [("agent-ops", "q-deploy"), ("agent-staging", "q-staging"),
                                   ("agent-ops", "q-rollout"), ("bot-release", "q-deploy"), ("bot-release", "q-notes"), ("bot-release", "q-blog"),
                                   ("agent-avery", "q-sign-in"), ("agent-calendar", "q-calendar"), ("agent-rollout", "q-today")] {
            responses["POST /agent/conversations/\(session)/decisions/\(request)/answer"] = ["status": 200, "body": ["ok": true]]
        }
        // The asking conversations, opened by "From …" and "Other…".
        for (id, title) in [("agent-ops", "Release ops"), ("agent-staging", "Check the staging cluster")] {
            responses["GET /agent/conversations/\(id)"] = ["status": 200, "body": [
                "title": title, "messages": [], "timelineEvents": [], "isOwner": true, "readOnly": false]]
        }
        try listQuestions([deploy, notes, staging])
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: sent)
    }

    /// A Task's own chat asks its open question and takes the answer there.
    func testATasksChatAsksItsQuestionAndAnswersThere() throws {
        app = launch(page: "agent",
                     extra: ["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/agent-ops"])
        let card = decision("Roll out 1.4 to production?")
        let asked = card.waitForExistence(timeout: 30)
        sleep(1) // let the push finish before the capture
        shot("task-chat-question")
        XCTAssertTrue(asked, "The question is not in the Task's chat")
        openCard("Roll out 1.4 to production?")
        shot("task-chat-question-sheet")
        app.buttons["Ship it"].firstMatch.tap()
        app.buttons["question.send"].tap()
        let body = try answerBody(session: "agent-ops", request: "q-deploy")
        XCTAssertEqual(body["choices"] as? [String], ["Ship it"])
        XCTAssertNil(body["answeredIn"], "An answer in the chat says it was given in the Inbox")
        XCTAssertTrue(card.waitForNonExistence(timeout: 10), "The answered question is still asked")
        shot("task-chat-question-answered")
    }

    func testATasksChatSaysWhyAnAnswerWasRefused() throws {
        XCUIDevice.shared.appearance = .dark
        defer { XCUIDevice.shared.appearance = .light }
        let question = "Roll out 1.4 to production now, or wait until the remaining QA checks on the staging cluster have finished?"
        var ask = try XCTUnwrap((deploy["inputRequests"] as? [[String: Any]])?.first)
        ask["question"] = question
        responses["GET /agent/conversations/agent-ops"] = ["status": 200, "body": [
            "title": "Release ops", "isOwner": true, "readOnly": false, "timelineEvents": [],
            "messages": [["id": "m1", "role": "assistant", "parts": [["type": "text", "text": "The build is green."]]]]]]
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/answer"] = [
            "status": 409, "body": ["error": ["message": "Please try again."]]]
        // Writes the fixture file, so it comes after every response above.
        try listQuestions([InboxUITests.row("agent-ops", "Release ops", ask)])
        app = launch(page: "agent",
                     extra: ["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/agent-ops"])
        XCTAssertTrue(decision(question).waitForExistence(timeout: 30))
        sleep(1)
        shot("task-chat-question-dark-long")
        openCard(question)
        app.buttons["Wait for QA"].firstMatch.tap()
        app.buttons["question.send"].tap()
        let inSheet = app.staticTexts["question.failure"]
        XCTAssertTrue(inSheet.waitForExistence(timeout: 8))
        app.buttons["Close question"].firstMatch.tap()
        let failure = app.staticTexts["chat.decision.failure"]
        XCTAssertTrue(failure.waitForExistence(timeout: 8), "The chat does not say why")
        XCTAssertEqual(failure.label, "Please try again.")
        XCTAssertTrue(decision(question).exists, "The refused question is not asked again")
        sleep(1)
        shot("task-chat-question-refused")
    }

    /// The Task summary lists the questions on its own, so the chat reads again once it closes.
    func testAnAnswerInTheTaskSummaryLeavesNoQuestionInTheChat() throws {
        app = launch(page: "agent",
                     extra: ["-open-links", "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/agent-ops"])
        let question = "Roll out 1.4 to production?"
        XCTAssertTrue(decision(question).waitForExistence(timeout: 30))
        app.buttons["agent-summary-button"].tap()
        // The summary's row: the chat behind asks the same question.
        let row = app.scrollViews["agent-summary-list"].staticTexts[question]
        XCTAssertTrue(row.waitForExistence(timeout: 8), "No question in the summary")
        row.tap()
        app.buttons["Ship it"].firstMatch.tap()
        app.buttons["question.send"].tap()
        _ = try answerBody(session: "agent-ops", request: "q-deploy")
        try listQuestions([])
        XCTAssertTrue(app.buttons["Close question"].waitForNonExistence(timeout: 5), "The question sheet stays up")
        app.buttons["Close summary"].tap()
        XCTAssertTrue(app.buttons["Close summary"].waitForNonExistence(timeout: 5), "The summary stays up")
        XCTAssertTrue(decision(question).waitForNonExistence(timeout: 5), "The chat still asks it")
    }

    /// An answer given on the card in a Bot's chat does not claim the Inbox.
    func testAChatCardAnswerDoesNotSayInbox() throws {
        var ask = (deploy["inputRequests"] as? [[String: Any]])?.first ?? [:]
        let choice = "Wait for QA (Recommended)"
        ask["options"] = ["Ship it", choice]
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", ask)])
        openCard("Roll out 1.4 to production?")
        XCTAssertFalse(app.buttons["question.send"].isEnabled)
        shot("decision-verbatim")
        app.buttons[choice].firstMatch.tap()
        XCTAssertTrue(app.buttons["question.send"].isEnabled)
        app.buttons["question.send"].tap()
        let body = try answerBody(session: "bot-release", request: "q-deploy")
        XCTAssertEqual(body["choices"] as? [String], [choice])
        XCTAssertNil(body["answeredIn"], "An answer in the chat says it was given in the Inbox")
    }

    func testFailedChatAnswerStaysEditable() throws {
        XCUIDevice.shared.appearance = .dark
        defer { XCUIDevice.shared.appearance = .light }
        let ask = try XCTUnwrap((deploy["inputRequests"] as? [[String: Any]])?.first)
        responses["POST /agent/conversations/bot-release/decisions/q-deploy/answer"] = [
            "status": 409, "body": ["error": ["message": "Please try again."]]]
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", ask)],
                        extra: ["-AppleInterfaceStyle", "Dark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"])
        shot("decision-chat-dark-large")
        openCard("Roll out 1.4 to production?")
        app.buttons["Wait for QA"].tap()
        let send = app.buttons["question.send"]
        send.tap()
        XCTAssertTrue(app.staticTexts["question.failure"].waitForExistence(timeout: 8))
        XCTAssertTrue(send.isEnabled)
        shot("decision-retry-dark-large")
    }

    func testGroupStopsAfterSkippingItsOwnCards() throws {
        try listQuestions([notes, staging])
        app = launch(page: "inbox")
        let review = app.buttons["inbox.reviewGroup"].firstMatch
        XCTAssertTrue(review.waitForExistence(timeout: 10))
        shot("decision-inbox-groups")
        review.tap()
        let skip = app.buttons["inbox.skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 5))
        let title = app.staticTexts["question.title"]
        let initial = title.label
        shot("decision-group-skip")
        skip.tap()
        XCTAssertNotEqual(initial, title.label)
        skip.tap()
        XCTAssertTrue(skip.waitForNonExistence(timeout: 5))
        XCTAssertTrue(review.exists)
    }

    func testSnoozedQuestionStillOpensInChat() throws {
        var ask = try XCTUnwrap((deploy["inputRequests"] as? [[String: Any]])?.first)
        ask["snoozedUntil"] = ISO8601DateFormatter().string(from: .now.addingTimeInterval(3600))
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", ask)])
        openCard("Roll out 1.4 to production?")
        XCTAssertTrue(app.buttons["Ship it"].exists)
        app.buttons["question.more"].tap()
        XCTAssertTrue(app.buttons["Unsnooze"].waitForExistence(timeout: 5))
    }

    /// #5969: a named chat the backend asks a Bot's questions in shows them, as its push says.
    func testANamedBotChatShowsTheBotsQuestion() throws {
        let ask = (deploy["inputRequests"] as? [[String: Any]])?.first ?? [:]
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", ask)], named: true)
        shot("named-bot-chat")
        openCard("Roll out 1.4 to production?")
        app.buttons["Ship it"].firstMatch.tap()
        app.buttons["question.send"].tap()
        let body = try answerBody(session: "bot-release", request: "q-deploy")
        XCTAssertEqual(body["choices"] as? [String], ["Ship it"])
    }

    /// Removed from the last team while away: the relaunch shows that team from the device, and
    /// once the list comes back empty its questions leave the Inbox and the open one closes.
    func testLosingTheLastTeamClearsTheInbox() throws {
        let run = UUID().uuidString
        app = launch(page: "inbox", env: ["NUPHOS_PREVIEW_LAUNCH_CACHE": run])
        XCTAssertTrue(listed("Roll out 1.4 to production?").waitForExistence(timeout: 15), "The Inbox did not load")
        app.terminate()

        // The relaunch's own read fails, so the team from the device stays until the question is open.
        // It opens on Tasks: opened on the Inbox, the app would not poll the list.
        responses["GET /teams"] = ["status": 500, "body": ["error": ["message": "Server error"]]]
        try listQuestions([deploy, notes, staging])
        app = launch(page: "agent", env: ["NUPHOS_PREVIEW_LAUNCH_CACHE": run])
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        XCTAssertTrue(listed("Roll out 1.4 to production?").waitForExistence(timeout: 5), "The Inbox did not load")
        openQuestion("Roll out 1.4 to production?")
        XCTAssertTrue(app.buttons["Ship it"].waitForExistence(timeout: 5), "The question did not open")

        // The team refuses the next poll, so the app reads the teams again: none is left.
        responses["GET /agent/conversations"] = ["status": 401, "body": ["error": ["message": "Unauthorized"]]]
        responses["GET /teams"] = ["status": 200, "body": ["teams": [Any]()]]
        try listQuestions([deploy, notes, staging])
        let closed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: app.buttons["Ship it"])
        XCTAssertEqual(XCTWaiter().wait(for: [closed], timeout: 20), .completed, "The last team's question stayed open")
        shot("inbox-without-a-team")
        XCTAssertFalse(listed("Roll out 1.4 to production?").exists, "The last team's question is still listed")
    }

    /// The body of the answer the app sent for a question, once it has gone.
    private func answerBody(session: String, request: String) throws -> [String: Any] {
        try sentBody("POST /agent/conversations/\(session)/decisions/\(request)/answer")
    }

    /// The body the app sent with `key`, once it has gone.
    private func sentBody(_ key: String) throws -> [String: Any] {
        var body: [String: Any]?
        let found = NSPredicate { _, _ in
            let lines = (try? String(contentsOf: self.sent, encoding: .utf8))?.split(separator: "\n") ?? []
            body = lines.lazy.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .first { $0["request"] as? String == key }?["body"] as? [String: Any]
            return body != nil
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: found, object: nil)], timeout: 15),
                       .completed, "Nothing was sent to \(key)")
        return try XCTUnwrap(body)
    }

    /// The list groups the questions by who asked, one line each; a question opens on its own,
    /// an answer leaves the list and opens the next one. An answer given in the Inbox says so
    /// (#3548), so the chat can say "Answered in Inbox".
    func testAnswersAQuestionFromTheInbox() throws {
        app = launch(page: "agent")

        let inboxTab = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(inboxTab.waitForExistence(timeout: 10), "No Inbox tab")
        // Native tab badges render visually but are not exposed as the button's
        // value on iOS 26. The populated Inbox and screenshots verify this flow.
        inboxTab.tap()

        // Grouped under who asked; still badged on the Inbox title.
        let row = listed("Roll out 1.4 to production?")
        XCTAssertTrue(row.waitForExistence(timeout: 5), "The question is not listed")
        // Wide, a tap opens it beside the list: VoiceOver must say it can be activated.
        if app.windows.firstMatch.horizontalSizeClass == .regular {
            XCTAssertEqual(row.elementType, .button, "A wide row is not announced as a button")
        }
        XCTAssertTrue(app.staticTexts["Release Lead"].exists, "No group for the Bot that asked")
        XCTAssertTrue(app.staticTexts["Check the staging cluster"].exists, "No group for the Task that asked")
        XCTAssertTrue(inboxTab.isSelected)
        XCTAssertFalse(app.buttons["Mark as done"].exists, "A to-do is still marked done")
        shot("2-list")

        row.tap()
        XCTAssertTrue(app.buttons["Ship it"].waitForExistence(timeout: 5), "The question did not open")
        if app.windows.firstMatch.horizontalSizeClass == .compact {
            XCTAssertTrue(app.buttons["question.source"].exists)
            XCTAssertFalse(app.buttons["inbox.skip"].exists)
            app.buttons["Ship it"].tap()
            app.buttons["question.send"].tap()
            XCTAssertTrue(inboxTab.waitForExistence(timeout: 5))
            XCTAssertTrue(inboxTab.isSelected)
            let body = try answerBody(session: "agent-ops", request: "q-deploy")
            XCTAssertEqual(body["choices"] as? [String], ["Ship it"])
            XCTAssertEqual(body["answeredIn"] as? String, "inbox")
            return
        }
        XCTAssertTrue(app.buttons["inbox.source"].exists, "No link to who asked")
        XCTAssertFalse(app.buttons["Open conversation"].exists)
        XCTAssertTrue(app.buttons["Snooze"].exists, "No Snooze")
        XCTAssertTrue(app.buttons["Dismiss"].exists, "No Dismiss")
        XCTAssertFalse(app.buttons["Skip"].exists, "Skip is still offered")
        shot("3-question")

        // The answer leaves the list and opens the next question; there is nothing to undo.
        app.buttons["Ship it"].tap()
        XCTAssertTrue(app.buttons["Friendly"].waitForExistence(timeout: 5), "The next question did not open")
        XCTAssertFalse(app.buttons["Undo"].exists, "The answer still offers Undo")
        shot("4-answered")
        let body = try answerBody(session: "agent-ops", request: "q-deploy")
        XCTAssertEqual(body["choices"] as? [String], ["Ship it"])
        XCTAssertEqual(body["answeredIn"] as? String, "inbox", "The Inbox's answer does not say it was given in the Inbox")
        try listQuestions([notes, staging])

        // The source's name opens the conversation that asked.
        openQuestion("Which node pool should the staging cluster use?")
        XCTAssertTrue(app.staticTexts["Which node pool should the staging cluster use?"].waitForExistence(timeout: 5))
        app.buttons["inbox.source"].tap()
        XCTAssertTrue(app.navigationBars.staticTexts["Check the staging cluster"].waitForExistence(timeout: 10)
                      || app.staticTexts["Check the staging cluster"].waitForExistence(timeout: 1),
                      "The asking conversation did not open")
    }

    /// A question the body links opens as a question of the Inbox, over the one that names it.
    func testAQuestionLinkedInAQuestionBodyIsAnsweredInTheInbox() throws {
        try openObject("decision/q-notes")
        let title = app.staticTexts.matching(NSPredicate(
            format: "identifier == 'question.title' AND label == %@", "Which tone should the 1.4 release notes take?")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15), "The linked question did not open")
        shot("inbox-linked-question")
        app.buttons["Friendly"].firstMatch.tap()
        app.buttons.matching(NSPredicate(format: "identifier == 'question.send' AND enabled == true")).firstMatch.tap()
        let body = try answerBody(session: "bot-release", request: "q-notes")
        XCTAssertEqual(body["choices"] as? [String], ["Friendly"])
        XCTAssertEqual(body["answeredIn"] as? String, "inbox")
        XCTAssertTrue(title.waitForNonExistence(timeout: 10), "The answered question stayed open")
        XCTAssertTrue(listed("Roll out 1.4 to production?").waitForExistence(timeout: 5), "The Inbox is not under it")
    }

    /// The Inbox lists one card per computer screen, the oldest; a link to a newer one still opens that one, to be answered.
    func testALinkedQuestionTheInboxDoesNotListOpens() throws {
        let newer = signIn.merging(["id": "q-calendar", "question": "Sign in to calendar.northwind.example", "askedAt": "2026-11-03T09:42:00Z"]) { $1 }
        try openObject("decision/q-calendar", among: [InboxUITests.row("agent-avery", "Avery", signIn),
                                                      InboxUITests.row("agent-calendar", "Book the review", newer)])
        let title = app.staticTexts.matching(NSPredicate(
            format: "identifier == 'question.title' AND label == %@", "Sign in to calendar.northwind.example")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15), "The linked question did not open")
        XCTAssertFalse(title.waitForNonExistence(timeout: 3), "The linked question closed by itself")
        shot("inbox-linked-question-not-listed")
        app.buttons["I'm done"].firstMatch.tap()
        let body = try answerBody(session: "agent-calendar", request: "q-calendar")
        XCTAssertEqual(body["choices"] as? [String], ["I'm done"])
        XCTAssertEqual(body["answeredIn"] as? String, "inbox")
        XCTAssertTrue(title.waitForNonExistence(timeout: 10), "The answered question stayed open")
        XCTAssertTrue(listed("Roll out 1.4 to production?").waitForExistence(timeout: 5), "The Inbox is not under it")
    }

    /// The other objects open where a post's do, and one the viewer cannot see says only that.
    func testObjectsLinkedInAQuestionBodyOpen() throws {
        try openObject("todo/todo-notes")
        XCTAssertTrue(app.navigationBars["Todo"].waitForExistence(timeout: 15), "The linked to-do did not open")
        XCTAssertTrue(app.descendants(matching: .any)["entity.todo.todo-notes"].exists)
        app.navigationBars["Todo"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Todo"].waitForNonExistence(timeout: 5))

        try openObject("trigger/trigger-nightly")
        XCTAssertTrue(app.staticTexts["trigger-instruction"].firstMatch.waitForExistence(timeout: 15), "The linked Trigger did not open")
        XCTAssertFalse(app.staticTexts["trigger-instruction"].firstMatch.waitForNonExistence(timeout: 3), "The linked Trigger closed by itself")

        try openObject("todo/todo-gone")
        XCTAssertTrue(app.descendants(matching: .any)["Item unavailable"].waitForExistence(timeout: 15), "Nothing says it is unavailable")
        XCTAssertFalse(app.buttons["entity.openTask"].exists)

        try openObject("thread/agent-staging")
        XCTAssertTrue(app.navigationBars.staticTexts["Check the staging cluster"].waitForExistence(timeout: 15), "The linked Task did not open")
    }

    /// Opens the deploy question from the Inbox and taps the link its body starts with, to the object at `path`. `others` ask too.
    private func openObject(_ path: String, among others: [[String: Any]] = []) throws {
        responses["POST /teams/64b5f1c2e4b0a1d2c3e4f5a6/entity-refs/resolve"] = ["status": 200, "body": ["refs": [
            ["kind": "decision", "id": "q-notes", "accessible": true, "title": "Which tone should the 1.4 release notes take?",
             "status": "pending", "target": ["sessionId": "bot-release"]],
            ["kind": "decision", "id": "q-calendar", "accessible": true, "title": "Sign in to calendar.northwind.example",
             "status": "pending", "target": ["sessionId": "agent-calendar"]],
            ["kind": "todo", "id": "todo-notes", "accessible": true, "title": "Ship the 1.4 release notes", "status": "open",
             "target": ["sessionId": "agent-ops"]],
            ["kind": "todo", "id": "todo-gone", "accessible": false],
            ["kind": "trigger", "id": "trigger-nightly", "accessible": true, "title": "Nightly build check", "status": "paused",
             "scheduleLabel": "Every day at 02:00", "target": ["sessionId": "agent-ops"]],
            ["kind": "thread", "id": "agent-staging", "accessible": true, "title": "Check the staging cluster", "status": "idle",
             "bot": false, "agentRuntime": "codex", "target": ["sessionId": "agent-staging"]],
        ]]]
        responses["GET /agent/triggers"] = ["status": 200, "body": [[
            "id": "trigger-nightly", "name": "Nightly build check", "enabled": false, "triggerType": "cron",
            "cronExpression": "0 2 * * *", "scheduleDescription": "Every day at 02:00", "canManage": true,
            "messageTemplate": "Check last night's build and post the result here."]]]
        var asking = deploy
        var request = try XCTUnwrap((deploy["inputRequests"] as? [[String: Any]])?.first)
        request["body"] = "[This object](nuphos://\(path)) comes first."
        asking["inputRequests"] = [request]
        try listQuestions([asking, notes] + others)
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")
        if !wideInbox {
            XCTAssertTrue(app.buttons["Background"].waitForExistence(timeout: 5))
            app.buttons["Background"].tap()
        }
        // The sheet also says the body as plain text under its title, which has no links.
        let text = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS 'comes first.' AND identifier != 'question.context'")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 15), "The body did not show")
        sleep(1) // past the sheet's entrance
        text.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 10)).tap()
    }

    /// A file the body cites (`![…](https://nuphos.ai/_reply-images/<groupId>)`) shows as the
    /// group's files, read with the viewer's access, not as an image link nothing can load.
    func testAQuestionBodyShowsTheFilesItCites() throws {
        let group = "0123456789abcdef01234567"
        responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/\(group)/download"] = ["status": 200, "body": [
            "groupId": group, "createdAt": "2026-11-03T09:00:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
            "files": [["id": "f-wide", "fileName": "wide.png", "contentType": "image/png", "status": "ready",
                       "downloadUrl": "file://$FIXTURE_DIR/media/wide.png"]],
        ]]
        var cited = deploy
        var request = (cited["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["body"] = "The new header, as built:\n\n![header](https://nuphos.ai/_reply-images/\(group))"
        cited["inputRequests"] = [request]
        try listQuestions([cited])
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")

        if !wideInbox, app.buttons["Background"].waitForExistence(timeout: 3) { app.buttons["Background"].tap() }
        XCTAssertTrue(app.buttons["Open wide.png"].waitForExistence(timeout: 15), "The cited image never showed")
        XCTAssertFalse(app.buttons["https://nuphos.ai/_reply-images/\(group)"].exists, "The citation showed as a link")
        shot("inbox-cited-file")
    }

    func testAQuestionWhoseFilesFailToReadDoesNotSayTheyExpired() throws {
        let group = "0123456789abcdef89abcdef"
        responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/\(group)/download"] = ["status": 500, "body": ["error": ["code": "internal_error", "message": "The files could not be read"]]]
        var attached = deploy
        var request = (attached["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["files"] = [group]
        attached["inputRequests"] = [request]
        try listQuestions([attached])
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")
        // The wide Inbox shows a question's files on a `TransferCard`.
        try XCTSkipIf(wideInbox)
        expandAttachments()
        XCTAssertTrue(app.staticTexts["Unavailable"].waitForExistence(timeout: 10), "A failed read does not say the file is unavailable")
        XCTAssertFalse(app.staticTexts["File expired — no longer available."].exists, "A failed read says the file expired")
        shot("inbox-question-files-failed")

        responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/\(group)/download"] = ["status": 200, "body": [
            "groupId": group, "createdAt": "2026-11-03T09:00:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
            "files": [["id": "f-wide", "fileName": "wide.png", "contentType": "image/png", "status": "ready",
                       "downloadUrl": "file://$FIXTURE_DIR/media/wide.png"]],
        ]]
        try listQuestions([attached])
        app.buttons["Retry"].firstMatch.tap()
        XCTAssertTrue(attachment("wide.png").waitForExistence(timeout: 10), "Retry did not bring the file back")
        shot("inbox-question-files-retried")
    }

    /// Files the agent attaches to a question (`files`) show under its body, in light and dark,
    /// and a video among them plays in the viewer, as in a chat.
    func testAQuestionShowsTheFilesAttachedToIt() throws {
        let group = "0123456789abcdef89abcdef"
        responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/\(group)/download"] = ["status": 200, "body": [
            "groupId": group, "createdAt": "2026-11-03T09:00:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
            "files": [["id": "f-wide", "fileName": "wide.png", "contentType": "image/png", "status": "ready",
                       "downloadUrl": "file://$FIXTURE_DIR/media/wide.png"],
                      ["id": "f-clip", "fileName": "clip.mp4", "contentType": "video/mp4", "status": "ready",
                       "downloadUrl": "file://$FIXTURE_DIR/media/clip.mp4"]],
        ]]
        var attached = deploy
        var request = (attached["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["files"] = [group]
        attached["inputRequests"] = [request]
        try listQuestions([attached])
        defer { XCUIDevice.shared.appearance = .light }
        for style in ["Light", "Dark"] {
            XCUIDevice.shared.appearance = style == "Dark" ? .dark : .light
            app = launch(page: "inbox")
            openQuestion("Roll out 1.4 to production?")
            if wideInbox {
                XCTAssertTrue(app.buttons["Open wide.png"].waitForExistence(timeout: 15))
                XCTAssertTrue(app.buttons["Open clip.mp4"].exists)
            } else {
                expandAttachments()
                XCTAssertTrue(attachment("wide.png").waitForExistence(timeout: 10))
                XCTAssertTrue(attachment("clip.mp4").exists)
            }
            shot("inbox-question-files-\(style.lowercased())")
            app.terminate()
        }
        XCUIDevice.shared.appearance = .light
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")
        if wideInbox {
            app.buttons["Open clip.mp4"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.descendants(matching: .any)["clip.mp4"].exists)
        } else {
            expandAttachments()
            attachment("clip.mp4").tap()
            XCTAssertTrue(app.otherElements["QLPreviewControllerView"].firstMatch.waitForExistence(timeout: 10), "Quick Look did not open")
        }
        shot("inbox-question-video")
    }

    /// Snooze sets a question aside until one of its times: it leaves the list for the Snoozed section,
    /// which says when it comes back, and Unsnooze brings it back now. Dismiss asks for an optional
    /// reason for the agent, and is sent at once.
    func testSnoozesAndDismissesAQuestionInTheInbox() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/snooze"] = ["status": 200, "body": ["ok": true]]
        responses["POST /agent/conversations/bot-release/decisions/q-notes/resolve"] = ["status": 200, "body": ["ok": true]]
        // Added after setUp wrote the file, so write them for the app to find.
        try listQuestions([deploy, notes, staging])
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")

        showActions()
        let snooze = app.buttons["Snooze"]
        let dismiss = app.buttons["Dismiss"]
        XCTAssertTrue(snooze.waitForExistence(timeout: 10), "No Snooze")
        XCTAssertTrue(dismiss.exists, "No Dismiss")
        XCTAssertFalse(app.buttons["Skip"].exists, "Skip is still offered")
        let wide = app.windows.firstMatch.horizontalSizeClass == .regular
        if wide {
            XCTAssertEqual(snooze.frame.minY, dismiss.frame.minY, accuracy: 1)
        }
        shot("snooze-1-question")

        snooze.tap()
        let hour = app.buttons["1 hour"]
        XCTAssertTrue(hour.waitForExistence(timeout: 5), "Snooze does not offer its times")
        XCTAssertTrue(app.buttons["Tomorrow, 9:00"].exists, "No tomorrow morning")
        shot("snooze-2-menu")

        // The server lists it snoozed from now on: out of the list, into the Snoozed section.
        var snoozed = deploy
        var request = (snoozed["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["snoozedUntil"] = ISO8601DateFormatter().string(from: .now.addingTimeInterval(3_600))
        snoozed["inputRequests"] = [request]
        hour.tap()
        // Written after the tap, so a poll can't close the sheet and its menu first.
        try listQuestions([snoozed, notes, staging])
        if !wide {
            XCTAssertTrue(app.buttons["Close question"].waitForNonExistence(timeout: 5))
            openQuestion("Which tone should the 1.4 release notes take?")
        }
        XCTAssertTrue(app.buttons["Friendly"].waitForExistence(timeout: 5), "The next question did not open")

        // Dismiss asks for a reason, which may be left out.
        showActions()
        app.buttons["Dismiss"].tap()
        let reason = app.textFields["Reason (optional)"].firstMatch
        XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
        reason.tap()
        reason.typeText("The drafts are not ready yet")
        shot("snooze-3-dismiss-reason")
        // Sent at once: the card closes on the dismissal rather than holding it back.
        confirmDismissal()
        XCTAssertTrue(reason.waitForNonExistence(timeout: 5), "The dismissal still asks for a reason")
        let body = try sentBody("POST /agent/conversations/bot-release/decisions/q-notes/resolve")
        XCTAssertEqual(body["reason"] as? String, "The drafts are not ready yet")
        XCTAssertFalse(app.buttons["Undo"].exists, "The dismissal still offers Undo")
        var blog = notes
        blog["inputRequests"] = (notes["inputRequests"] as? [[String: Any]])?.filter { $0["id"] as? String == "q-blog" }
        try listQuestions([snoozed, blog, staging])

        if !wide {
            XCTAssertTrue(app.buttons["Close question"].waitForNonExistence(timeout: 5))
            XCTAssertTrue(listed("Post the 1.4 release notes to the blog too?").waitForExistence(timeout: 5))
        }
        let row = app.descendants(matching: .any).matching(identifier: "inbox.snoozed").firstMatch
        // The snooze may have read the list before that write: the next poll is 15 s away.
        XCTAssertTrue(row.waitForExistence(timeout: 30) && row.isHittable, "No Snoozed section")
        XCTAssertTrue(app.staticTexts["Snoozed"].exists, "The Snoozed section has no heading")
        XCTAssertTrue(row.staticTexts["Roll out 1.4 to production?"].exists, "The snoozed row does not name its question")
        XCTAssertFalse(listed("Roll out 1.4 to production?").exists, "The snoozed question is still in the list")
        shot("snooze-4-snoozed-section")

        // Tapped while the server still lists it snoozed: a poll that read the unsnoozed list
        // first would take the button away (#5297). The next poll, every 15 s, brings it back.
        app.buttons["Unsnooze"].firstMatch.tap()
        let unsnoozed = NSPredicate { _, _ in
            let lines = (try? String(contentsOf: self.sent, encoding: .utf8))?.split(separator: "\n") ?? []
            return lines.contains { line in
                let sent = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                return sent?["request"] as? String == "POST /agent/conversations/agent-ops/decisions/q-deploy/snooze"
                    && (sent?["body"] as? [String: Any])?["until"] is NSNull
            }
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: unsnoozed, object: nil)], timeout: 15),
                       .completed, "Unsnooze sent nothing")
        try listQuestions([deploy, blog, staging])
        XCTAssertTrue(listed("Roll out 1.4 to production?").waitForExistence(timeout: 20), "Unsnooze did not bring it back")
        XCTAssertFalse(row.exists, "The question is still snoozed")
    }

    /// "Other…" opens a text box with its send button; the words are the answer. A question with
    /// no options has the box already. A plan keeps only Approve and Reject.
    /// A question from a Task a Bot dispatched is in the Bot's group, naming the Task, as on Desktop
    /// (#2774): Tasks does not list that Task, so a group of its own would point at nothing there.
    func testABotsTaskQuestionIsInTheBotsGroup() throws {
        var changelog = InboxUITests.row(
            "agent-changelog", "Write the changelog",
            ["id": "q-guide", "category": "preference", "question": "Link the migration guide?",
             "options": ["Yes", "No"], "askedAt": "2026-11-03T09:45:00Z", "status": "open"])
        changelog["parentSessionId"] = "bot-release"
        try listQuestions([deploy, notes, staging, changelog])
        app = launch(page: "inbox")

        let row = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND label BEGINSWITH %@", "inbox.row", "Link the migration guide?")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The Task's question is not listed")
        shot("bot-task-group")
        XCTAssertEqual(row.label, "Link the migration guide?")
        XCTAssertEqual(row.value as? String, "Write the changelog", "The row does not name the Task that asked")
        XCTAssertEqual(app.buttons["inbox.reviewGroup"].firstMatch.label, "Review 3", "The Bot should include its Task in the same round")
        let lead = app.staticTexts["Release Lead"].firstMatch
        XCTAssertTrue(lead.exists, "No group for the Bot")
        XCTAssertGreaterThan(row.frame.minY, lead.frame.minY, "The Task's question is not under its Bot")
        XCTAssertLessThan(row.frame.minY, app.staticTexts["Release ops"].firstMatch.frame.minY, "The Bot's group lost its order")
    }

    func testAnswersInWordsWithOther() throws {
        try listQuestions([deploy, staging, plan])
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()

        listed("Roll out 1.4 to production?").tap()
        XCTAssertTrue(app.buttons["Other…"].waitForExistence(timeout: 10), "No Other…")
        XCTAssertFalse(app.textFields["Your answer"].exists, "The text box shows before Other…")
        app.buttons["Other…"].tap()
        let words = app.textFields["Your answer"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Ship after the 18:00 freeze")
        shot("5-other")
        app.buttons[wideInbox ? "Send answer" : "question.send"].firstMatch.tap()
        try listQuestions([staging, plan])
        XCTAssertEqual(try answerBody(session: "agent-ops", request: "q-deploy")["text"] as? String, "Ship after the 18:00 freeze")

        // Words only: the box is there without Other….
        openQuestion("Which node pool should the staging cluster use?")
        XCTAssertTrue(app.textFields["Your answer"].waitForExistence(timeout: 5), "No text box without options")
        XCTAssertFalse(app.buttons["Other…"].exists)

        // A plan: Approve or Reject, nothing in words.
        openQuestion("Approve the plan \"Move staging to the new cluster\"?")
        XCTAssertTrue(app.buttons["Approve"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Other…"].exists, "A plan is answered in words")
    }

    /// "Other…" and Dismiss's reason are one choice: the wide form keeps only the last one tapped
    /// open (#8851), and iPhone's sheet asks for the reason in an alert. Neither loses what was typed.
    func testOtherAndDismissOpenOneFieldAtATime() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/resolve"] = ["status": 200, "body": ["ok": true]]
        // Launched once in each theme, for the screenshots: `XCUIDevice.appearance` does not reach the app on CI.
        for theme in ["light", "dark"] {
            app = launch(page: "agent", extra: ["-appTheme", theme])
            app.tabBars.buttons["Inbox"].firstMatch.tap()
            openQuestion("Roll out 1.4 to production?")
            XCTAssertTrue(app.buttons["Other…"].waitForExistence(timeout: 10), "No Other…")
            let words = app.textFields["Your answer"].firstMatch
            let reason = wideInbox ? app.textFields["Reason (optional)"].firstMatch : app.alerts.textFields.firstMatch

            app.buttons["Other…"].tap()
            XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
            words.typeText("After QA signs off")
            showActions()
            app.buttons["Dismiss"].tap()
            XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
            if wideInbox { XCTAssertTrue(words.waitForNonExistence(timeout: 5), "Other…'s box is still open beside Dismiss's") }
            reason.tap()
            reason.typeText("Shipped by hand")
            if wideInbox {
                app.buttons["Other…"].tap()
                XCTAssertTrue(reason.waitForNonExistence(timeout: 5), "Dismiss's box is still open beside Other…'s")
            } else {
                app.alerts.firstMatch.buttons["Cancel"].tap()
                XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 5), "Cancel does not close the reason's alert")
            }
            XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open its box again")
            XCTAssertEqual(words.value as? String, "After QA signs off", "The words typed were lost")
            shot("one-field-other-\(theme)")
            showActions()
            app.buttons["Dismiss"].tap()
            XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not open its field again")
            if wideInbox { XCTAssertTrue(words.waitForNonExistence(timeout: 5), "Other…'s box is still open beside Dismiss's") }
            XCTAssertEqual(reason.value as? String, "Shipped by hand", "The reason typed was lost")
            shot("one-field-dismiss-\(theme)")
        }

        confirmDismissal()
        let body = try sentBody("POST /agent/conversations/agent-ops/decisions/q-deploy/resolve")
        XCTAssertEqual(body["reason"] as? String, "Shipped by hand")
    }

    /// The keyboard's return key sends an answer in words, as the arrow beside it does.
    func testTheReturnKeySendsAnAnswerInWords() throws {
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        openQuestion("Roll out 1.4 to production?")
        XCTAssertTrue(app.buttons["Other…"].waitForExistence(timeout: 10), "No Other…")
        app.buttons["Other…"].tap()
        let words = app.textFields["Your answer"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Ship after the freeze\n")
        XCTAssertEqual(try answerBody(session: "agent-ops", request: "q-deploy")["text"] as? String, "Ship after the freeze")
    }

    /// In a Bot's chat too, "Other…" asks for the answer in the card's sheet, not in the chat's composer.
    func testOtherAnswersInWordsInABotChat() throws {
        let ask = { (row: [String: Any]) in (row["inputRequests"] as? [[String: Any]])?.first ?? [:] }
        var own = InboxUITests.row("bot-release", "Release Lead", ask(deploy))
        own["inputRequests"] = [ask(deploy), ask(plan)]
        try openBotChat(listing: [own])
        XCTAssertFalse(app.buttons["question.other"].exists, "The card in the chat offers its answers")
        shot("7-bot-chat")

        openCard(try XCTUnwrap(ask(plan)["question"] as? String))
        XCTAssertFalse(app.buttons["question.other"].exists, "Other… on the plan")
        app.buttons["Close question"].tap()
        XCTAssertTrue(app.buttons["Close question"].waitForNonExistence(timeout: 5), "The plan did not close")

        openCard("Roll out 1.4 to production?")
        let send = app.buttons["question.send"]
        XCTAssertFalse(send.isEnabled, "Send is on with nothing picked")
        app.buttons["question.other"].tap()
        let words = app.textFields["question.other"]
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not ask for the answer in the sheet")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "Replying to")).firstMatch.exists,
                       "The chat's composer quotes the question")
        words.typeText("Ship after the freeze")
        shot("8-bot-chat-other-typed")
        send.tap()
        XCTAssertEqual(try answerBody(session: "bot-release", request: "q-deploy")["text"] as? String, "Ship after the freeze")
    }

    /// A Bot's chat shows a question as a short card, with who asked, the question, what was found
    /// in one line, and one button. Its sheet has the options, the background and, in its menu, Dismiss.
    func testABotChatCardOpensTheQuestionAndDismisses() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/resolve"] = ["status": 200, "body": ["ok": true]]
        // Asked by a Task under the Bot, with more to read than a line.
        var task = deploy
        task["parentSessionId"] = "bot-release"
        var request = (task["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["body"] = (1...8).map { "Finding \($0): the canary held for thirty minutes." }.joined(separator: "\n\n")
        task["inputRequests"] = [request]
        try openBotChat(listing: [task])
        shot("13-bot-chat-card")

        let heading = decision("Roll out 1.4 to production?")
        for label in ["Ship it", "Wait for QA", "Dismiss", "Snooze"] {
            XCTAssertFalse(app.buttons[label].exists, "The card in the chat offers \(label)")
        }
        XCTAssertGreaterThanOrEqual(heading.frame.height.rounded(), 44, "Answer is too small to hit")

        openCard("Roll out 1.4 to production?")
        XCTAssertTrue(app.buttons["question.source"].label.hasPrefix("Release ops"), "The source line does not name who asked")
        XCTAssertEqual(app.staticTexts["question.context"].label, "Finding 1: the canary held for thirty minutes.")
        let options = ["Ship it", "Wait for QA"].map { app.buttons[$0].frame } + [app.buttons["question.other"].frame]
        for (above, below) in zip(options, options.dropFirst()) {
            XCTAssertGreaterThan(below.minY, above.maxY, "The options are not one under the other")
            XCTAssertEqual(above.width, below.width, accuracy: 1, "The options are not one width")
        }
        XCTAssertFalse(app.buttons["question.send"].isEnabled, "Send is on with nothing picked")
        app.buttons["Background"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["question.background"].waitForExistence(timeout: 5), "Background does not open")
        sleep(1)
        shot("14-bot-chat-sheet-background")

        app.buttons["question.more"].tap()
        XCTAssertTrue(app.buttons["Snooze"].waitForExistence(timeout: 5), "The menu has no Snooze")
        // The menu can appear in accessibility before its opening animation finishes.
        let dismiss = app.buttons["Dismiss"]
        XCTAssertTrue(dismiss.wait(for: \.isHittable, toEqual: true, timeout: 5))
        dismiss.tap()
        let reason = app.textFields["Reason (optional)"].firstMatch
        XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss did not ask for a reason")
        app.alerts.firstMatch.buttons["Dismiss"].tap()
        XCTAssertTrue(heading.waitForNonExistence(timeout: 5), "Dismiss left the question in the chat")
    }

    /// A question the agent withdraws leaves its Bot's open chat with the next read, and the
    /// question still open stays (#4175).
    func testAWithdrawnQuestionLeavesTheBotChat() throws {
        try openBotChat(listing: [notes], asking: "Post the 1.4 release notes to the blog too?")
        let withdrawn = decision("Post the 1.4 release notes to the blog too?")
        let kept = decision("Which tone should the 1.4 release notes take?")
        XCTAssertTrue(kept.exists, "The other open question is not in the Bot's chat")
        shot("20-bot-chat-before-withdraw")

        var row = notes
        row["inputRequests"] = (row["inputRequests"] as? [[String: Any]] ?? []).filter { $0["id"] as? String != "q-blog" }
        try listQuestions([row])
        XCTAssertTrue(withdrawn.waitForNonExistence(timeout: 10), "The withdrawn question is still in the Bot's chat")
        XCTAssertTrue(kept.exists, "The question still open left the Bot's chat")
        sleep(1) // past the card's exit animation
        shot("21-bot-chat-after-withdraw")
    }

    /// A secret a Task under the Bot asks for is given in the Bot's chat, with the task's masked
    /// card: saved on the asking conversation, never sent to the task to be answered there.
    func testABotChatAsksForASecretWithTheSecureInputCard() throws {
        responses["POST /agent/conversations/agent-ops/secrets"] = ["status": 200, "body": ["path": "/tmp/nuphos-secret-a1/0/DEPLOY_TOKEN"]]
        responses["POST /agent/conversations/agent-ops/decisions/q-token/resolve"] = ["status": 200, "body": ["ok": true]]
        var task = InboxUITests.row("agent-ops", "Release ops", [
            "id": "q-token", "category": "credential", "question": "The rollout needs a deploy token.",
            "secretName": "DEPLOY_TOKEN", "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        task["parentSessionId"] = "bot-release"
        try openBotChat(listing: [task], asking: "The rollout needs a deploy token.")
        openCard("The rollout needs a deploy token.")
        XCTAssertTrue(app.buttons["question.source"].label.hasPrefix("Release ops"), "The source line does not name who asked")

        let field = app.secureTextFields["Paste the value"]
        let masked = field.waitForExistence(timeout: 10)
        shot("15-bot-chat-secret")
        XCTAssertTrue(masked, "No masked input for the secret in the Bot's chat")
        XCTAssertFalse(app.buttons["Answer in the task"].exists, "The secret is still sent to the task to be answered")
        XCTAssertTrue(app.buttons["question.more"].exists, "The sheet has no menu to dismiss it from")

        field.tap()
        field.typeText("fixture-value")
        // Masked, not counted: on slower Macs typeText drops some of a secure field's characters.
        XCTAssertEqual(Set(field.value as? String ?? ""), ["•"], "The value is not masked")
        shot("16-bot-chat-secret-typed")
        app.buttons["Send secret"].tap()
        XCTAssertTrue(app.staticTexts["DEPLOY_TOKEN saved on the task's runtime."].waitForExistence(timeout: 10),
                      "The secret was not saved on the conversation that asked")
        XCTAssertFalse(app.buttons["chat.decision"].exists, "A saved secret still waits")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "fixture-value")).firstMatch.exists,
                       "The value shows in the chat")
        shot("17-bot-chat-secret-saved")
    }

    /// The Inbox asks for a secret with the same masked card, saved on the conversation that asked.
    func testTheInboxAsksForASecretWithTheSecureInputCard() throws {
        responses["POST /agent/conversations/agent-ops/secrets"] = ["status": 200, "body": ["path": "/tmp/nuphos-secret-a1/0/DEPLOY_TOKEN"]]
        responses["POST /agent/conversations/agent-ops/decisions/q-token/resolve"] = ["status": 200, "body": ["ok": true]]
        try listQuestions([InboxUITests.row("agent-ops", "Release ops", [
            "id": "q-token", "category": "credential", "question": "The rollout needs a deploy token.",
            "secretName": "DEPLOY_TOKEN", "askedAt": "2026-11-03T09:40:00Z", "status": "open"])])
        app = launch(page: "agent")
        app.buttons["Inbox"].firstMatch.tap()
        openQuestion("The rollout needs a deploy token.")

        XCTAssertTrue(app.buttons[wideInbox ? "inbox.source" : "question.source"].waitForExistence(timeout: 10), "The question did not open")
        let field = app.secureTextFields["Paste the value"]
        let masked = field.waitForExistence(timeout: 10)
        shot("18-inbox-secret")
        XCTAssertTrue(masked, "No masked input for the secret in the Inbox")
        XCTAssertEqual(mics.count, 0, "A secret has a microphone")
        XCTAssertFalse(app.staticTexts["Answer it in Release ops."].exists, "The secret is still sent to the task to be answered")

        field.tap()
        field.typeText("fixture-value")
        app.buttons[wideInbox ? "Send securely" : "Send secret"].tap()
        let saved = try sentBody("POST /agent/conversations/agent-ops/secrets")
        XCTAssertEqual(saved["name"] as? String, "DEPLOY_TOKEN")
        if wideInbox {
            XCTAssertTrue(app.staticTexts["DEPLOY_TOKEN saved on the task's runtime."].waitForExistence(timeout: 10))
        } else {
            XCTAssertTrue(app.otherElements["inbox.empty"].waitForExistence(timeout: 10), "The saved request stayed in the Inbox")
            XCTAssertFalse(field.exists)
        }
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "fixture-value")).firstMatch.exists,
                       "The value shows in the Inbox")
        shot("19-inbox-secret-saved")
    }

    /// A secret can be declined (#3474): Dismiss sits under its masked card as under any question,
    /// and the reason goes to the agent as a dismissal. No value is sent.
    func testDismissesASecretInTheInboxWithAReason() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-token/resolve"] = ["status": 200, "body": ["ok": true]]
        try listQuestions([InboxUITests.row("agent-ops", "Release ops", [
            "id": "q-token", "category": "credential", "question": "The rollout needs a deploy token.",
            "secretName": "DEPLOY_TOKEN", "askedAt": "2026-11-03T09:40:00Z", "status": "open"])])
        app = launch(page: "inbox")
        openQuestion("The rollout needs a deploy token.")

        XCTAssertTrue(app.secureTextFields["Paste the value"].waitForExistence(timeout: 10), "No masked input for the secret")
        showActions()
        let dismiss = app.buttons["Dismiss"]
        XCTAssertTrue(dismiss.waitForExistence(timeout: 5), "A secret cannot be dismissed")
        XCTAssertTrue(app.buttons["Snooze"].exists, "A secret cannot be snoozed")
        shot("20-inbox-secret-dismiss")

        dismiss.tap()
        let reason = app.textFields["Reason (optional)"].firstMatch
        XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
        reason.tap()
        reason.typeText("Use the token already in CI")
        shot("21-inbox-secret-dismiss-reason")
        confirmDismissal()
        let body = try sentBody("POST /agent/conversations/agent-ops/decisions/q-token/resolve")
        XCTAssertEqual(body["reason"] as? String, "Use the token already in CI")
        try listQuestions([])
        XCTAssertFalse(app.staticTexts["DEPLOY_TOKEN saved on the task's runtime."].exists, "A value was sent")
        XCTAssertFalse(listed("The rollout needs a deploy token.").exists, "The dismissed secret is still listed")
    }

    /// In a Bot's chat, an integration question naming providers opens the same scoped credential picker
    /// as the Inbox, never "Answer in the task"; once saved, the chat still lists only the Bot's questions.
    func testABotChatIntegrationQuestionChoosesCredentialsOnItsCard() throws {
        responses["GET /agent/credential-options"] = ["status": 200, "body": [
            "awsRoles": [["roleId": "role-prod", "accountId": "111122223333", "accountAlias": "prod-account"]],
            "gcpServiceAccounts": [["serviceAccountId": "sa-release", "projectId": "release-builds",
                                    "serviceAccountEmail": "release@release-builds.iam.gserviceaccount.com"]]]]
        responses["PATCH /agent/conversations/agent-ops/credentials"] = ["status": 200, "body": [
            "credentialAccess": ["gcpServiceAccountIds": ["sa-release"]], "options": [:]]]
        let question = "Select a Google Cloud account so I can read the release bucket."
        var task = InboxUITests.row("agent-ops", "Release ops", [
            "id": "q-gcp", "category": "integration", "question": question,
            "providers": ["gcp"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        task["parentSessionId"] = "bot-release"
        // Asked outside this Bot: never in its chat, before or after a save.
        try openBotChat(listing: [task, staging], asking: question)
        openCard(question)
        let choose = app.buttons["Choose credentials"]
        let offered = choose.waitForExistence(timeout: 10)
        shot("20-bot-chat-integration")
        XCTAssertTrue(offered, "The Bot chat's integration card does not offer its credentials")
        XCTAssertFalse(app.buttons["Answer in the task"].exists, "The question is still sent to the task to be answered")

        choose.tap()
        let account = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "release-builds")).firstMatch
        XCTAssertTrue(account.waitForExistence(timeout: 10), "The picker does not list the Google Cloud account")
        XCTAssertFalse(app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "prod-account")).firstMatch.exists,
                       "The picker lists a provider the question did not ask for")
        account.tap()
        shot("21-bot-chat-picker")
        // Done with the question still listed open: the card says why, and the other Bot's question stays out.
        app.buttons["Done"].firstMatch.tap()
        let failure = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "adds no credential")).firstMatch
        XCTAssertTrue(failure.waitForExistence(timeout: 10), "A save that leaves the question open says nothing")
        XCTAssertFalse(app.staticTexts["Which node pool should the staging cluster use?"].exists,
                       "A question outside this Bot joined its chat after the save")
        shot("22-bot-chat-still-open")
    }

    /// Opens the release chat as a Bot's 1:1, where the Bot's questions and those under it show.
    /// `named`: its owner named it, so it is a group to every client, yet the backend still asks the Bot's questions there.
    private func openBotChat(listing: [[String: Any]], asking question: String = "Roll out 1.4 to production?", extra: [String] = [],
                             named: Bool = false) throws {
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-release"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["faces"] = [["id": "bot-release", "name": "Release Lead", "agent": ["avatar": "05"]]]
        body["questionsBotId"] = "bot-release"
        if named { body["group"] = true }
        detail["body"] = body
        responses["GET /agent/conversations/chat-release"] = detail
        try listQuestions(listing)
        app = launch(extra: extra)
        app.staticTexts["release-planning"].firstMatch.tap()
        XCTAssertTrue(decision(question).waitForExistence(timeout: 15), "The question is not in the Bot's chat")
    }

    private func decision(_ question: String) -> XCUIElement {
        app.buttons.matching(identifier: "chat.decision").matching(NSPredicate(format: "label CONTAINS %@", question)).firstMatch
    }

    private func openCard(_ question: String) {
        let title = decision(question)
        // The chat only has the rows near the screen: look above, then back below.
        _ = title.waitForExistence(timeout: 3)
        for swipe in 0..<8 where !title.exists {
            if swipe < 3 { app.swipeDown() } else { app.swipeUp() }
        }
        XCTAssertTrue(title.waitForExistence(timeout: 5), "No card asks “\(question)”")
        title.tap()
        XCTAssertTrue(app.staticTexts["question.title"].waitForExistence(timeout: 5), "Answer does not open the question")
        sleep(1) // past the sheet's entrance
    }

    /// An integration question is answered in the Inbox: its conversation's credential picker
    /// opens there, with the member's own GitHub to select, and nothing navigates away.
    func testAnIntegrationQuestionChoosesCredentialsInTheInbox() throws {
        responses["GET /agent/credential-options"] = ["status": 200, "body": [
            "personalCredentials": [["provider": "github", "login": "octocat"]]]]
        responses["PATCH /agent/conversations/agent-ops/credentials"] = ["status": 200, "body": [
            "credentialAccess": ["personalCredentialIds": ["github"]], "options": [:]]]
        var github = deploy
        github["inputRequests"] = [["id": "q-github", "category": "integration",
                                    "question": "Select your own GitHub so I can open the PR as you.",
                                    "providers": ["github"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"],
                                   // One naming the member's own GitHub: answered by that alone, with no picker.
                                   ["id": "q-own", "category": "integration",
                                    "question": "Connect your own GitHub so I can push as you.",
                                    "credentials": [["provider": "personal", "id": "github"]],
                                    "askedAt": "2026-11-03T09:41:00Z", "status": "open"]]
        try listQuestions([github])
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        openQuestion("Select your own GitHub so I can open the PR as you.")
        let choose = app.buttons["Choose credentials"]
        XCTAssertTrue(choose.waitForExistence(timeout: 10), "The integration card does not offer its credentials")
        shot("9-inbox-integration")

        choose.tap()
        let own = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "octocat")).firstMatch
        XCTAssertTrue(own.waitForExistence(timeout: 10), "The picker does not list the member's own GitHub")
        own.tap()
        shot("10-inbox-integration-picker")
        app.buttons["Done"].firstMatch.tap()
        // Saved in place: the Inbox stays.
        XCTAssertTrue(app.staticTexts["Select your own GitHub so I can open the PR as you."].waitForExistence(timeout: 5))

        openQuestion("Connect your own GitHub so I can push as you.")
        XCTAssertTrue(app.buttons["Use your own GitHub"].waitForExistence(timeout: 5),
                      "The own-GitHub question does not offer the member's credential")
    }

    /// A question naming the member's own Gmail, not connected yet, starts the Gmail sign-in from its
    /// card rather than sending them to the desktop (#5895). The sign-in here fails, and the card says why.
    func testAnOwnCredentialNotConnectedYetSignsInFromTheCard() throws {
        try assertOwnGmailSignsInFromTheCard(accounts: [])
    }

    /// One the provider now refuses is not connected either: the card signs in to it again.
    func testAnOwnCredentialNeedingReconnectSignsInFromTheCard() throws {
        try assertOwnGmailSignsInFromTheCard(accounts: [
            ["provider": "gmail", "login": "riley@example.com", "status": "reconnect_required"]])
    }

    private func assertOwnGmailSignsInFromTheCard(accounts: [[String: String]]) throws {
        responses["GET /agent/credential-options"] = ["status": 200, "body": ["personalCredentials": accounts]]
        responses["POST /personal-credentials/gmail/start"] = ["status": 503, "body": ["error": "Gmail sign-in is unavailable"]]
        var gmail = deploy
        gmail["inputRequests"] = [["id": "q-gmail", "category": "integration",
                                   "question": "Connect your Gmail so I can summarize your mail.",
                                   "credentials": [["provider": "personal", "id": "gmail"]],
                                   "askedAt": "2026-11-03T09:41:00Z", "status": "open"]]
        try listQuestions([gmail])
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        openQuestion("Connect your Gmail so I can summarize your mail.")
        let own = app.buttons["Use your own Gmail"]
        XCTAssertTrue(own.waitForExistence(timeout: 10), "The own-Gmail question does not offer the member's credential")
        own.tap()

        XCTAssertNotNil(try sentBody("POST /personal-credentials/gmail/start")["teamId"], "The card does not start the Gmail sign-in")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Nuphos Desktop")).firstMatch
            .waitForExistence(timeout: 3), "The card still sends the member to the desktop")
    }

    /// An integration question's picker lists only the providers it asks for. Done says why when the
    /// question is still open, and leaves once a credential it asks for is selected. Every other card is
    /// answered on itself: one naming no provider with its options or words, a sign-in status card with
    /// its options, and a words-only card under a markdown body with its question in view.
    func testAnIntegrationQuestionOffersItsProvidersAndOneNamingNoneTakesWords() throws {
        responses["GET /agent/credential-options"] = ["status": 200, "body": [
            "awsRoles": [["roleId": "role-prod", "accountId": "111122223333", "accountAlias": "prod-account"]],
            "gcpServiceAccounts": [["serviceAccountId": "sa-release", "projectId": "release-builds",
                                    "serviceAccountEmail": "release@release-builds.iam.gserviceaccount.com"]]]]
        responses["PATCH /agent/conversations/agent-ops/credentials"] = ["status": 200, "body": [
            "credentialAccess": ["gcpServiceAccountIds": ["sa-release"]], "options": [:]]]
        for id in ["q-play", "q-signin", "q-repo"] {
            responses["POST /agent/conversations/agent-ops/decisions/\(id)/answer"] = ["status": 200, "body": ["ok": true]]
        }
        let gcp: [String: Any] = ["id": "q-gcp", "category": "integration",
                                  "question": "Select a Google Cloud account so I can read the release bucket.",
                                  "providers": ["gcp"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"]
        let play: [String: Any] = ["id": "q-play", "category": "integration",
                                   "question": "How should I handle Android releases stuck in Play review?",
                                   "body": "I have no read access to the Play Console, so I can't see the review status.",
                                   "options": ["I'll check the Publishing overview", "Wait for it to go live"],
                                   "askedAt": "2026-11-03T09:41:00Z", "status": "open"]
        let signIn: [String: Any] = ["id": "q-signin", "category": "credential",
                                     "question": "Sign in to GitHub once on the Mac mini, then pick Signed in",
                                     "options": ["Signed in", "Not now"], "askedAt": "2026-11-03T09:42:00Z", "status": "open"]
        let repo: [String: Any] = ["id": "q-repo", "category": "preference",
                                   "question": "Which repo gets the windows-signing environment?",
                                   "body": "**Done**: the signer role is assigned to **ZeaburOSS**.\n\n**Missing**:\n1. The repo\n2. The six variable names",
                                   "askedAt": "2026-11-03T09:43:00Z", "status": "open"]
        var ops = deploy
        ops["inputRequests"] = [gcp, play, signIn, repo]
        try listQuestions([ops])
        app = launch(page: "agent")
        app.buttons["Inbox"].firstMatch.tap()
        openQuestion("Select a Google Cloud account so I can read the release bucket.")
        let choose = app.buttons["Choose credentials"]
        XCTAssertTrue(choose.waitForExistence(timeout: 10), "The integration card does not offer its credentials")
        shot("1-integration-card")

        // Only Google Cloud: the AWS role answers nothing here.
        choose.tap()
        let account = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "release-builds")).firstMatch
        XCTAssertTrue(account.waitForExistence(timeout: 10), "The picker does not list the Google Cloud account")
        XCTAssertFalse(app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "prod-account")).firstMatch.exists,
                       "The picker lists a provider the question did not ask for")
        shot("2-picker-scoped")
        // Done with nothing new selected: the card says why it is still open.
        app.buttons["Done"].firstMatch.tap()
        let failure = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "adds no credential")).firstMatch
        XCTAssertTrue(failure.waitForExistence(timeout: 10), "A save that leaves the question open says nothing")
        shot("3-still-open-says-why")

        // Selecting the account answers it: the server closes the question, and it leaves the Inbox.
        choose.tap()
        XCTAssertTrue(account.waitForExistence(timeout: 10))
        account.tap()
        app.buttons["Done"].firstMatch.tap()
        // Answered after the tap, so a poll can't take the picker first. The save may read the list
        // before this write, and the next poll is 15 s away.
        ops["inputRequests"] = [play, signIn, repo]
        try listQuestions([ops])
        XCTAssertTrue(listed("Select a Google Cloud account so I can read the release bucket.").waitForNonExistence(timeout: 30),
                      "The answered question is still listed")
        shot("4-answered-leaves")

        // No connector names Play Console: its options and words, never a picker that can't answer it.
        openQuestion("How should I handle Android releases stuck in Play review?")
        XCTAssertTrue(app.buttons["I'll check the Publishing overview"].waitForExistence(timeout: 5),
                      "A question naming no provider hides its options")
        XCTAssertFalse(app.buttons["Choose credentials"].exists, "A question naming no provider offers a picker that can't answer it")
        shot("5-no-provider-options")
        app.buttons["Other…"].firstMatch.tap()
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "A question naming no provider can't be answered in words")
        field.typeText("Check the review status by hand and tell me")
        shot("6-no-provider-typed")
        // Answered first: the app hides it at once, so a poll can't take the card before the tap (#4295).
        app.buttons[wideInbox ? "Send answer" : "question.send"].firstMatch.tap()
        ops["inputRequests"] = [signIn, repo]
        try listQuestions([ops])
        XCTAssertTrue(listed("How should I handle Android releases stuck in Play review?").waitForNonExistence(timeout: 10),
                      "The answered question is still listed")

        // A sign-in status card: its options, never "Answer it in" the task.
        openQuestion("Sign in to GitHub once on the Mac mini, then pick Signed in")
        XCTAssertTrue(app.buttons["Signed in"].waitForExistence(timeout: 5), "A sign-in status card hides its options")
        XCTAssertTrue(app.buttons["Other…"].exists, "A credential question with options can't be answered in words (#4029)")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "Answer it in")).firstMatch.exists,
                       "A card sends its answer elsewhere")
        shot("7-status-card-options")
        app.buttons["Signed in"].firstMatch.tap()
        if !wideInbox { app.buttons["question.send"].tap() }
        ops["inputRequests"] = [repo]
        try listQuestions([ops])
        XCTAssertTrue(listed("Sign in to GitHub once on the Mac mini, then pick Signed in").waitForNonExistence(timeout: 10),
                      "The answered question is still listed")

        // Words only, under a markdown body: the question stays in view above its answers.
        openQuestion("Which repo gets the windows-signing environment?")
        let title = app.staticTexts[wideInbox ? "Which repo gets the windows-signing environment?" : "question.title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5) && title.isHittable, "The question is hidden")
        XCTAssertTrue(app.textFields["Your answer"].firstMatch.waitForExistence(timeout: 5), "A words-only question can't be answered")
        // The answers sit at the bottom, under the question, not over it.
        XCTAssertGreaterThan(app.buttons[wideInbox ? "Dismiss" : "question.send"].firstMatch.frame.minY, app.frame.height * 0.7, "The answers cover the question")
        shot("8-words-only-in-view")
    }

    /// #3468: a single- and a multi-select question are the same pills, "Other…", "Snooze" and "Dismiss"; a
    /// multi-select only picks any number of them, with a check, and sends them with the footer's Send.
    func testASingleAndAMultiSelectQuestionAreOneCard() throws {
        let single = InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-first", "category": "preference", "question": "Which region ships first?",
             "body": "The rollout starts after the freeze.", "options": ["us-east", "eu-west"],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        // Each from its own Task: the Inbox lists one question per source at a time.
        let multi = InboxUITests.row(
            "agent-rollout", "Rollout plan",
            ["id": "q-today", "category": "preference", "question": "Which regions ship today?",
             "body": "The rollout starts after the freeze.", "options": ["us-east", "eu-west", "ap-south"],
             "multiSelect": true, "askedAt": "2026-11-03T09:41:00Z", "status": "open"])
        try listQuestions([single, multi])
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()

        openQuestion("Which region ships first?")
        XCTAssertTrue(app.buttons["eu-west"].waitForExistence(timeout: 10), "No options")
        XCTAssertTrue(app.buttons["Other…"].exists)
        XCTAssertFalse(app.buttons["Skip"].exists)
        if wideInbox {
            XCTAssertTrue(app.buttons["Snooze"].exists && app.buttons["Dismiss"].exists)
            XCTAssertFalse(app.buttons["question.send"].exists)
        } else {
            XCTAssertTrue(app.buttons["question.more"].exists)
            XCTAssertFalse(app.buttons["question.send"].isEnabled)
            app.buttons["eu-west"].tap()
            XCTAssertTrue(app.buttons["question.send"].isEnabled)
            XCTAssertEqual(answersSent(), 0)
        }
        shot("13-inbox-single-select")

        openQuestion("Which regions ship today?")
        XCTAssertTrue(app.buttons["us-east"].waitForExistence(timeout: 10), "No options")
        shot("14-inbox-multi-select")
        let send = app.buttons["question.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "No Send for the picks")
        XCTAssertEqual(send.label, wideInbox ? "Answer 1 more" : "Send")
        XCTAssertTrue(app.buttons["us-east"].exists && app.buttons["Other…"].exists)
        XCTAssertFalse(app.textFields["Your answer"].exists, "The text box shows before Other…")
        XCTAssertFalse(app.buttons["Send answer"].exists, "The multi-select is still a form")
        XCTAssertFalse(send.isEnabled, "Send before anything is picked")
        // Send stays at the bottom on iPhone.
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertGreaterThan(send.frame.minY, app.frame.height * 0.7,
                                 "The footer is not pinned to the bottom")
        }
        app.buttons["us-east"].tap()
        app.buttons["ap-south"].tap()
        XCTAssertTrue(app.buttons["us-east"].isSelected && app.buttons["ap-south"].isSelected && !app.buttons["eu-west"].isSelected,
                      "A tap does not pick, or picks one only")
        XCTAssertTrue(send.isEnabled && send.label == "Send")
        // Once the picks have settled, so both checks draw alike.
        sleep(1)
        shot("15-inbox-multi-select-picked")
        // "Other" is an answer of its own: it clears the picks, and with the keyboard up Send stays above it.
        app.buttons["Other…"].tap()
        let words = app.textFields["Your answer"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        XCTAssertFalse(app.buttons["us-east"].isSelected, "Other is picked beside an option")
        XCTAssertFalse(send.isEnabled, "Send with Other picked and nothing typed")
        XCTAssertTrue(send.isHittable && words.isHittable, "Send or the text box is hidden")
        // The pinned card on iPhone rides above the keyboard.
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "No keyboard")
            XCTAssertLessThan(send.frame.maxY, app.keyboards.firstMatch.frame.minY, "Send is under the keyboard")
        }
        shot("16-inbox-multi-select-other")
        words.typeText("Every region but ap-south")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        send.tap()
        let body = try answerBody(session: "agent-rollout", request: "q-today")
        XCTAssertEqual(body["text"] as? String, "Every region but ap-south")
        XCTAssertNil(body["choices"], "Picks are sent beside the words")
        try listQuestions([single])
        XCTAssertTrue(listed("Which regions ship today?").waitForNonExistence(timeout: 5), "The answered question stayed")
    }

    /// A card asking several questions, one of them multi-select, picks the same capsules per
    /// question and sends them at once: options picked, or the answer typed, for a question with no
    /// options in its field from the start.
    func testAnswersSeveralQuestionsInOneCard() throws {
        let rollout = InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-rollout", "category": "preference", "question": "How should the staging rollout go?",
             // As the backend sends it: the questions written out after the separator for older clients.
             "body": "The new build passed CI.\n\n---\n\n**1. Which regions should get it first?** (any number)\n- us-east\n- eu-west\n- ap-south\n\n**2. Keep the old cluster afterwards?**\n- Keep it for a week\n- Delete it\n\n**3. Anything the release note must mention?**",
             "questions": [
                ["question": "Which regions should get it first?", "options": ["us-east", "eu-west", "ap-south"],
                 "multiSelect": true],
                ["question": "Keep the old cluster afterwards?", "options": ["Keep it for a week", "Delete it"]],
                ["question": "Anything the release note must mention?"],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        try listQuestions([rollout])
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        XCTAssertTrue(listed("How should the staging rollout go?").waitForExistence(timeout: 10),
                      "The question is not listed")
        openQuestion("How should the staging rollout go?")
        shot("11-inbox-several-questions")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "(any number)")).firstMatch.exists,
                       "The list written out for older clients shows beside the form")

        let next = app.buttons["question.next"]
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertFalse(next.isEnabled)
        app.buttons["us-east"].tap()
        app.buttons["eu-west"].tap()
        shot("decision-multiple")
        next.tap()
        app.buttons["Keep it for a week"].tap()
        next.tap()
        let note = app.textFields.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        note.tap()
        note.typeText("Mention the new region picker.")
        next.tap()
        let send = app.buttons["question.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertTrue(send.isEnabled && send.label == "Send 3 answers")
        shot("12-inbox-several-questions-filled")

        send.tap()
        try listQuestions([])
        XCTAssertTrue(listed("How should the staging rollout go?").waitForNonExistence(timeout: 5),
                      "The answered question stayed")
    }

    /// #5257: in a card of several questions, typing under one question's "Other…" and then picking
    /// another's "Other…" keeps both answers, and Send stays reachable above the keyboard.
    func testOtherOnTwoQuestionsKeepsBothAnswers() throws {
        let rollout = InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-two", "category": "preference", "question": "How should the rollout go?",
             "questions": [
                ["question": "Which region goes first?", "options": ["us-east", "eu-west"]],
                ["question": "When should it start?", "options": ["Today", "Tomorrow"]],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        try listQuestions([rollout])
        app = launch(page: "agent")
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        openQuestion("How should the rollout go?")
        let other = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Other"))
        XCTAssertTrue(other.firstMatch.waitForExistence(timeout: 10))
        shot("17-inbox-two-questions")

        other.element(boundBy: 0).tap()
        let first = app.textFields["Your answer"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5), "Other… does not open a text box")
        first.typeText("ap-south")
        shot("18-inbox-two-questions-first-other")

        if wideInbox {
            other.element(boundBy: 1).tap()
            let fields = app.textFields.matching(identifier: "Your answer")
            XCTAssertEqual(fields.element(boundBy: 0).value as? String, "ap-south")
            fields.element(boundBy: 1).typeText("Next Monday")
        } else {
            app.buttons["question.next"].tap()
            other.firstMatch.tap()
            words.typeText("Next Monday")
            app.buttons["question.next"].tap()
            XCTAssertTrue(app.buttons["question.review.0"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["question.review.0"].label.contains("ap-south"))
            XCTAssertTrue(app.buttons["question.review.1"].label.contains("Next Monday"))
        }
        let send = app.buttons["question.send"]
        XCTAssertTrue(send.isEnabled && send.isHittable)
        shot("19-inbox-two-questions-both-other")

        send.tap()
        let body = try answerBody(session: "agent-ops", request: "q-two")
        let answers = try XCTUnwrap(body["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.map { $0["text"] as? String }, ["ap-south", "Next Monday"])
    }

    // MARK: - Voice input

    private var words: XCUIElement { app.textFields.firstMatch }
    private var mics: XCUIElementQuery { app.buttons.matching(identifier: "Voice input") }
    private var finish: XCUIElement { app.buttons["Finish voice input"] }
    private var sendTake: XCUIElement { app.buttons["Send voice input"] }

    /// How the backend answers the check before recording, and then the recording.
    private func voice(access: [String: Any] = ["status": 204], says reply: [String: Any]) {
        let route = "/teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions"
        responses["GET \(route)/access"] = access
        responses["POST \(route)"] = reply
    }

    private func said(_ text: String, after delay: Int = 0) -> [String: Any] {
        ["status": 200, "delayMs": delay, "body": ["text": text, "language": "english"]]
    }

    /// The Inbox with `rows`, on a question, its microphone prompt answered with the first of `prompt`.
    private func openForVoice(_ rows: [[String: Any]], _ question: String, prompt: [String] = ["Allow"], extra: [String] = [],
                              env: [String: String] = [:]) throws {
        try listQuestions(rows)
        answerMicrophonePrompt(of: XCUIApplication(), with: prompt)
        app = launch(page: "inbox", extra: extra, env: env)
        XCTAssertTrue(listed(question).waitForExistence(timeout: 15), "The Inbox did not load")
        openQuestion(question)
    }

    private func expectWords(_ text: String, in field: XCUIElement? = nil, _ message: String, timeout: TimeInterval = 10) {
        let holds = expectation(for: NSPredicate(format: "exists == true AND value == %@", text), evaluatedWith: field ?? words)
        XCTAssertEqual(XCTWaiter.wait(for: [holds], timeout: timeout), .completed, message)
    }

    private func answersSent() -> Int {
        ((try? String(contentsOf: sent, encoding: .utf8)) ?? "").replacingOccurrences(of: "\\/", with: "/")
            .components(separatedBy: "/answer\"").count - 1
    }

    /// Both take a full tap, and the keyboard covers neither.
    private func expectReachable(_ elements: [XCUIElement]) {
        let keyboard = app.keyboards.firstMatch
        for element in elements {
            XCTAssertTrue(element.isHittable, "\(element.label) cannot be tapped")
            XCTAssertGreaterThanOrEqual(min(element.frame.width, element.frame.height), 43.5, "\(element.label) is too small to tap")
            XCTAssertTrue(app.windows.firstMatch.frame.contains(element.frame), "\(element.label) is off the screen")
            if keyboard.exists { XCTAssertLessThanOrEqual(element.frame.maxY, keyboard.frame.minY, "\(element.label) is under the keyboard") }
        }
    }

    /// #8633: "Other…" has the composer's microphone. What was said joins what was typed, to be
    /// edited; ■ never sends it.
    func testDictatesAnAnswerWithOther() throws {
        voice(says: said("the freeze ends"))
        try openForVoice([deploy, staging], "Roll out 1.4 to production?")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Wait until")
        let mic = mics.firstMatch, send = app.buttons[wideInbox ? "Send answer" : "question.send"].firstMatch
        XCTAssertTrue(mic.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        expectReachable([mic, send])
        shot("voice-1-idle")

        startRecording(app, mic: mic, stop: finish)
        expectReachable([app.buttons["Cancel voice input"], finish, sendTake])
        shot("voice-2-recording")
        finish.tap()

        expectWords("Wait until the freeze ends", "What was said did not join what was typed")
        shot("voice-3-transcribed")
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(answersSent(), 0, "The transcription was sent by itself")

        words.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        words.typeText(" today")
        expectWords("Wait until the freeze ends today", "The transcription cannot be edited")
        send.tap()
        XCTAssertEqual(try answerBody(session: "agent-ops", request: "q-deploy")["text"] as? String, "Wait until the freeze ends today")
    }

    /// ↑ sends what was typed and said as soon as it is transcribed, as in the composer.
    func testSendsADictatedAnswer() throws {
        voice(says: said("the freeze ends"))
        try openForVoice([deploy, staging], "Roll out 1.4 to production?")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Wait until")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        XCTAssertEqual(answersSent(), 0, "The take was sent while it was recorded")
        sendTake.tap()
        XCTAssertEqual(try answerBody(session: "agent-ops", request: "q-deploy")["text"] as? String, "Wait until the freeze ends")
        XCTAssertEqual(answersSent(), 1, "The answer was sent more than once")
    }

    /// ↑ sends only words that arrive: a failed, silent or cancelled take leaves the question open and
    /// what was typed in its box.
    func testArrowSendsNothingWithoutATranscription() throws {
        voice(says: ["status": 503, "body": ["error": ["code": "transcription_failed", "message": "The recording couldn't be transcribed."]]])
        try openForVoice([deploy], "Roll out 1.4 to production?")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        words.typeText("Wait")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        sendTake.tap()
        let alert = app.alerts["Voice input failed"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "A failed take says nothing")
        alert.buttons["OK"].tap()
        expectWords("Wait", "A failed take changed what was typed")
        XCTAssertEqual(answersSent(), 0, "A failed take was sent")

        voice(says: said(""))
        try listQuestions([deploy])
        startRecording(app, mic: mics.firstMatch, stop: finish)
        sendTake.tap()
        XCTAssertTrue(sendTake.waitForNonExistence(timeout: 10), "A silent take does not end")
        Thread.sleep(forTimeInterval: 2)
        expectWords("Wait", "A silent take changed what was typed")
        XCTAssertEqual(answersSent(), 0, "A silent take was sent")

        voice(says: said("for QA", after: takeDelay))
        try listQuestions([deploy])
        startRecording(app, mic: mics.firstMatch, stop: finish)
        sendTake.tap()
        app.buttons["Cancel voice input"].tap()
        waitPastTheTake()
        expectWords("Wait", "A take cancelled after ↑ changed what was typed")
        XCTAssertEqual(answersSent(), 0, "A take cancelled after ↑ was sent")

        voice(says: said("for QA"))
        try listQuestions([deploy])
        startRecording(app, mic: mics.firstMatch, stop: finish)
        sendTake.tap()
        XCTAssertEqual(try answerBody(session: "agent-ops", request: "q-deploy")["text"] as? String, "Wait for QA")
        XCTAssertEqual(answersSent(), 1, "The answer was sent more than once")
    }

    /// The largest text leaves the microphone and Send beside the words, above the keyboard.
    func testDictationFitsTheLargestText() throws {
        voice(says: said("the freeze ends"))
        try openForVoice([deploy], "Roll out 1.4 to production?",
                         extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Wait")
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        expectReachable([mics.firstMatch, app.buttons[wideInbox ? "Send answer" : "question.send"].firstMatch])
        shot("voice-large-1-idle")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        expectReachable([app.buttons["Cancel voice input"], finish, sendTake])
        shot("voice-large-2-recording")
    }

    /// Only the answer in words is dictated: a dismissal's reason, and words about a credential, are typed.
    func testOnlyOtherIsDictatedInTheInbox() throws {
        let key = InboxUITests.row("agent-staging", "Check the staging cluster", [
            "id": "q-key", "category": "credential", "question": "Which key should the deploy use?",
            "options": ["The current one", "A new one"], "askedAt": "2026-11-03T09:20:00Z", "status": "open"])
        try openForVoice([deploy, key], "Which key should the deploy use?")
        XCTAssertTrue(app.buttons["Other…"].waitForExistence(timeout: 10))
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        XCTAssertEqual(mics.count, 0, "Words about a credential have a microphone")

        openQuestion("Roll out 1.4 to production?")
        showActions()
        XCTAssertTrue(app.buttons["Dismiss"].waitForExistence(timeout: 10))
        app.buttons["Dismiss"].firstMatch.tap()
        XCTAssertTrue(app.textFields["Reason (optional)"].waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
        XCTAssertEqual(mics.count, 0, "A dismissal's reason has a microphone")
        if !wideInbox { app.alerts.firstMatch.buttons["Cancel"].tap() }
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        XCTAssertEqual(mics.count, 1, "Other… has no microphone of its own")
    }

    /// Without a subscription the microphone opens the plans before it records, as in a chat.
    func testDictationWithoutASubscriptionOpensThePlans() throws {
        voice(access: ["status": 402, "body": ["error": ["code": "subscription_required", "message": "Voice input is included with a Nuphos subscription."]]],
              says: said("never recorded"))
        try openForVoice([deploy], "Roll out 1.4 to production?", env: ["NUPHOS_PREVIEW_STORE": "{}"])
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        words.typeText("Wait")
        mics.firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["paywall-title"].waitForExistence(timeout: 10), "The microphone did not open the plans")
        XCTAssertFalse(finish.exists, "Voice input started recording")
        shot("voice-paywall")
        app.buttons["paywall-close"].tap()
        expectWords("Wait", "The plans lost what was typed")
    }

    /// A take that fails says so and keeps the words; the next one, and ✕, work as in a chat.
    func testAFailedDictationKeepsTheWords() throws {
        voice(says: ["status": 503, "body": ["error": ["code": "transcription_failed", "message": "The recording couldn't be transcribed."]]])
        try openForVoice([deploy], "Roll out 1.4 to production?")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        words.typeText("Wait")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        finish.tap()
        let alert = app.alerts["Voice input failed"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "A failed take says nothing")
        alert.buttons["OK"].tap()
        expectWords("Wait", "A failed take lost what was typed")

        voice(says: said("for QA"))
        try listQuestions([deploy])
        startRecording(app, mic: mics.firstMatch, stop: finish)
        app.buttons["Cancel voice input"].tap()
        expectWords("Wait", "A cancelled take changed what was typed")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        finish.tap()
        expectWords("Wait for QA", "The microphone does not work again after a failed take")
        XCTAssertEqual(answersSent(), 0, "A take was sent by itself")
    }

    /// Without microphone access the app says where to allow it, as in a chat.
    func testDictationWithoutMicrophoneAccessSaysSo() throws {
        voice(says: said("never recorded"))
        try openForVoice([deploy], "Roll out 1.4 to production?", prompt: ["Don’t Allow", "Don't Allow"])
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        mics.firstMatch.tap()
        let alert = app.alerts["Voice input failed"]
        // Touching the app lets the monitor answer the prompt.
        for _ in 0..<5 where !alert.waitForExistence(timeout: 3) { app.swipeUp() }
        XCTAssertTrue(alert.staticTexts["Allow microphone access for Nuphos in Settings to use voice input."].exists, "The alert does not say why")
        alert.buttons["OK"].tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "The text box is gone")
    }

    /// A form's questions each dictate their own words, one at a time; closing a take's box ends it.
    func testDictatesIntoTheQuestionItWasStartedIn() throws {
        voice(says: said("next Monday", after: 1500))
        let rollout = InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-two", "category": "preference", "question": "How should the rollout go?",
             "questions": [
                ["question": "Which region goes first?", "options": ["us-east", "eu-west"]],
                ["question": "When should it start?", "options": ["Today", "Tomorrow"]],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        try openForVoice([rollout], "How should the rollout go?")
        let other = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Other"))
        XCTAssertTrue(other.firstMatch.waitForExistence(timeout: 10))
        other.element(boundBy: 0).tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("ap-south")
        if !wideInbox {
            app.buttons["question.next"].tap()
            other.firstMatch.tap()
            startRecording(app, mic: mics.firstMatch, stop: finish)
            finish.tap()
            expectWords("next Monday", "The second question lost its dictation")
            app.buttons["question.next"].tap()
            XCTAssertTrue(app.buttons["question.review.0"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["question.review.0"].label.contains("ap-south"))
            app.buttons["question.review.0"].tap()
            voice(says: said("next Monday", after: takeDelay))
            try listQuestions([rollout])
            startRecording(app, mic: mics.firstMatch, stop: finish)
            finish.tap()
            XCTAssertTrue(app.buttons["Cancel voice input"].exists, "The transcription ended before its box closed")
            app.buttons["eu-west"].tap()
            XCTAssertTrue(finish.waitForNonExistence(timeout: 5))
            app.buttons["question.next"].tap()
            waitPastTheTake()
            XCTAssertEqual(answersSent(), 0)
        } else {
            other.element(boundBy: 1).tap()
            let fields = app.textFields.matching(identifier: "Your answer")
            XCTAssertTrue(fields.element(boundBy: 1).waitForExistence(timeout: 5), "The second Other… does not open its own box")
            XCTAssertEqual(mics.count, 2, "Each box has its own microphone")

            startRecording(app, mic: mics.element(boundBy: 1), stop: finish)
            XCTAssertEqual(mics.count, 1, "The box being dictated still shows its microphone")
            XCTAssertFalse(mics.firstMatch.isEnabled, "Two boxes can record at once")
            shot("voice-form-recording")
            finish.tap()
            expectWords("next Monday", in: fields.element(boundBy: 1), "What was said is not in the box it was started in")
            XCTAssertEqual(fields.element(boundBy: 0).value as? String, "ap-south", "What was said went to another question")
            shot("voice-form-transcribed")

            // Picking an option closes the first box while its words are on the way.
            voice(says: said("next Monday", after: takeDelay))
            try listQuestions([rollout])
            startRecording(app, mic: mics.element(boundBy: 0), stop: finish)
            finish.tap()
            XCTAssertTrue(app.buttons["Cancel voice input"].exists, "The transcription ended before its box closed")
            app.buttons["eu-west"].firstMatch.tap()
            XCTAssertTrue(finish.waitForNonExistence(timeout: 5), "The take goes on without its box")
            waitPastTheTake()
            XCTAssertEqual(words.value as? String, "next Monday", "What was said went to another question")
            XCTAssertEqual(answersSent(), 0, "A take was sent by itself")

        }
        app.buttons["question.send"].tap()
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.first?["choices"] as? [String], ["eu-west"])
        XCTAssertEqual(answers.last?["text"] as? String, "next Monday")
    }

    /// In a form ↑ sends once no question is left, as Return does; until then its words only join the box.
    func testArrowSendsAFormOnlyWhenNoQuestionIsLeft() throws {
        voice(says: said("ap-south"))
        let rollout = InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-two", "category": "preference", "question": "How should the rollout go?",
             "questions": [
                ["question": "Which region goes first?", "options": ["us-east", "eu-west"]],
                ["question": "When should it start?", "options": ["Today", "Tomorrow"]],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
        try openForVoice([rollout], "How should the rollout go?")
        let other = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Other"))
        XCTAssertTrue(other.firstMatch.waitForExistence(timeout: 10))
        other.element(boundBy: 0).tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        sendTake.tap()
        if wideInbox { expectWords("ap-south", "The take did not fill the first answer") }
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(answersSent(), 0, "↑ sent a form with a question left")

        voice(says: said("next Monday"))
        try listQuestions([rollout])
        let second = wideInbox ? 1 : 0
        other.element(boundBy: second).tap()
        startRecording(app, mic: mics.element(boundBy: second), stop: finish)
        sendTake.tap()
        if !wideInbox {
            XCTAssertTrue(app.buttons["question.review.1"].waitForExistence(timeout: 10))
            XCTAssertEqual(answersSent(), 0)
            app.buttons["question.send"].tap()
        }
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.map { $0["text"] as? String }, ["ap-south", "next Monday"])
        XCTAssertEqual(answersSent(), 1, "The form was sent more than once")
    }

    /// A multi-select's Send waits for the take: what was typed is not sent without what is being said.
    func testAMultiSelectWaitsForItsDictation() throws {
        voice(says: said("the freeze ends", after: takeDelay))
        try openForVoice([InboxUITests.row(
            "agent-rollout", "Rollout plan",
            ["id": "q-today", "category": "preference", "question": "Which regions ship today?",
             "options": ["us-east", "eu-west", "ap-south"], "multiSelect": true,
             "askedAt": "2026-11-03T09:41:00Z", "status": "open"])], "Which regions ship today?")
        try expectSendWaitsForTheTake("multi-select")
        let body = try answerBody(session: "agent-rollout", request: "q-today")
        XCTAssertEqual(body["text"] as? String, "Wait until the freeze ends")
    }

    /// Several questions wait for the take too: the wide form's Send, once every question is
    /// answered, and on iPhone, which asks them one at a time, the Next that leaves the question.
    func testSeveralQuestionsWaitForTheirDictation() throws {
        voice(says: said("the freeze ends", after: takeDelay))
        try openForVoice([InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-two", "category": "preference", "question": "How should the rollout go?",
             "questions": [
                ["question": "Which region goes first?", "options": ["us-east", "eu-west"]],
                ["question": "When should it start?", "options": ["Today", "Tomorrow"]],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])], "How should the rollout go?")
        if wideInbox {
            XCTAssertTrue(app.buttons["Today"].waitForExistence(timeout: 10), "No options")
            app.buttons["Today"].firstMatch.tap()
            try expectSendWaitsForTheTake("several")
        } else {
            try expectSendWaitsForTheTake("several", button: "question.next", titled: "Next")
            XCTAssertTrue(app.buttons["Today"].waitForExistence(timeout: 10), "No second question")
            app.buttons["Today"].tap()
            app.buttons["question.next"].tap()
            XCTAssertTrue(app.buttons["question.review.1"].waitForExistence(timeout: 10), "No review")
            XCTAssertEqual(answersSent(), 0, "The form was sent before its review")
            app.buttons["question.send"].tap()
        }
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.first?["text"] as? String, "Wait until the freeze ends")
        XCTAssertEqual(answers.last?["choices"] as? [String], ["Today"])
    }

    /// Return in another question's box waits for the take as Send does, then sends as before.
    /// Only the wide form shows two boxes at once.
    func testReturnInAnotherQuestionWaitsForTheDictation() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPhone asks one question at a time")
        voice(says: said("the freeze ends", after: takeDelay))
        try openForVoice([InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-two", "category": "preference", "question": "How should the rollout go?",
             "questions": [
                ["question": "Which region goes first?", "options": ["us-east", "eu-west"]],
                ["question": "When should it start?", "options": ["Today", "Tomorrow"]],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])], "How should the rollout go?")
        let other = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Other"))
        XCTAssertTrue(other.firstMatch.waitForExistence(timeout: 10))
        other.element(boundBy: 0).tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Wait until")
        other.element(boundBy: 1).tap()
        let fields = app.textFields.matching(identifier: "Your answer")
        XCTAssertTrue(fields.element(boundBy: 1).waitForExistence(timeout: 5), "The second Other… does not open its own box")
        fields.element(boundBy: 1).tap()
        fields.element(boundBy: 1).typeText("Next Monday")

        startRecording(app, mic: mics.element(boundBy: 0), stop: finish)
        // The take's bar covers the first box, so the second is the only one there.
        expectWords("Next Monday", "The second question's box is not the one in reach")
        words.tap()
        words.typeText("\n")
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(answersSent(), 0, "Return left out what was being said")
        finish.tap()
        words.tap()
        words.typeText("\n")
        XCTAssertTrue(app.buttons["Cancel voice input"].exists, "The transcription ended before Return was pressed")
        expectWords("Wait until the freeze ends", in: fields.element(boundBy: 0), "What was said did not join what was typed", timeout: 30)
        XCTAssertEqual(answersSent(), 0, "Return left out what was being transcribed")

        fields.element(boundBy: 1).tap()
        fields.element(boundBy: 1).typeText("\n")
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.map { $0["text"] as? String }, ["Wait until the freeze ends", "Next Monday"])
        XCTAssertEqual(answersSent(), 1, "The form was sent more than once")
    }

    /// Long enough that the take is still being transcribed after whatever a test does to it next and
    /// the check that goes with it, which a slow simulator can stretch past 10 s.
    private let takeDelay = 20_000

    /// Until the words of a dropped take would have arrived, so that it shows that they did not.
    private func waitPastTheTake() { Thread.sleep(forTimeInterval: Double(takeDelay) / 1000 + 1) }

    /// On an open question: types under the first "Other…", records, and taps the footer's button while
    /// it records and while it is transcribed. Then the take is cancelled, the next one kept, and the
    /// button tapped.
    private func expectSendWaitsForTheTake(_ name: String, button: String = "question.send", titled: String = "Send") throws {
        let send = app.buttons[button]
        let other = app.buttons["Other…"].firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 10), "No Other…")
        other.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Wait until")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5) && send.label == titled, "The form is not ready to send")

        startRecording(app, mic: mics.firstMatch, stop: finish)
        shot("voice-\(name)-send-waits")
        // By its place, as a finger taps it, whether or not it is enabled.
        let place = send.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        place.tap()
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(answersSent(), 0, "Send left out what was being said")
        XCTAssertFalse(send.isEnabled, "Send can be tapped while a take is recorded")
        let aside = wideInbox ? ["Snooze", "Dismiss"] : ["question.more"]
        XCTAssertTrue(aside.allSatisfy { app.buttons[$0].isEnabled }, "Snooze or Dismiss waits for the take")
        app.buttons["Cancel voice input"].tap()
        expectWords("Wait until", "A cancelled take changed what was typed")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5), "Send stays off after a cancelled take")

        startRecording(app, mic: mics.firstMatch, stop: finish)
        finish.tap()
        place.tap()
        XCTAssertTrue(app.buttons["Cancel voice input"].exists, "The transcription ended before Send was tapped")
        XCTAssertFalse(send.isEnabled, "Send can be tapped while a take is transcribed")
        expectWords("Wait until the freeze ends", "What was said did not join what was typed", timeout: 30)
        XCTAssertEqual(answersSent(), 0, "Send left out what was being transcribed")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5), "Send stays off after the take")
        shot("voice-\(name)-send-ready")
        send.tap()
    }

    /// Words still on the way when another question opens reach neither question.
    func testLeavingAQuestionEndsItsDictation() throws {
        voice(says: said("for the wrong question", after: takeDelay))
        try openForVoice([deploy, staging], "Roll out 1.4 to production?")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        finish.tap()
        XCTAssertTrue(app.buttons["Cancel voice input"].exists, "The transcription ended before the question was left")
        openQuestion("Which node pool should the staging cluster use?")
        XCTAssertTrue(words.waitForExistence(timeout: 5), "No text box without options")
        words.tap()
        words.typeText("spot")
        waitPastTheTake()
        XCTAssertEqual(words.value as? String, "spot", "What was said went to another question")
        XCTAssertEqual(answersSent(), 0, "A take was sent by itself")

        // Left while it records: the microphone is free for a take of its own afterwards.
        startRecording(app, mic: mics.firstMatch, stop: finish)
        openQuestion("Roll out 1.4 to production?")
        XCTAssertFalse(finish.exists, "The take followed to another question")
        if !words.waitForExistence(timeout: 2) { app.buttons["Other…"].firstMatch.tap() }
        startRecording(app, mic: mics.firstMatch, stop: finish)
        app.buttons["Cancel voice input"].tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "Cancel did not end voice input")
    }

    private var wideInbox: Bool { app.windows.firstMatch.horizontalSizeClass == .regular }

    private func showActions() {
        if !wideInbox { app.buttons["question.more"].tap() }
    }

    private func confirmDismissal() {
        if wideInbox { app.buttons["Dismiss question"].tap() }
        else { app.alerts.firstMatch.buttons["Dismiss"].tap() }
    }

    private func expandAttachments() {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Attachments")).firstMatch.tap()
    }

    private func attachment(_ name: String) -> XCUIElement {
        app.buttons.matching(identifier: "question.attachment").matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    /// Its row in the list; wide, it may already be open beside it.
    private func openQuestion(_ question: String) {
        let close = app.buttons["Close question"]
        if close.exists && close.isHittable && !(listed(question).exists && listed(question).isHittable) {
            close.tap()
            XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        }
        XCTAssertTrue(listed(question).waitForExistence(timeout: 10))
        listed(question).tap()
    }

    /// A computer question shows that computer live, Take over, and where the sign-in stays (#4977).
    /// Offline, no desktop answers, so Take over waits for the picture. With `NUPHOS_DESKTOP_URL` set
    /// to a desktop server, the run shows it live instead.
    func testAComputerQuestionOffersDictationInTheInbox() throws {
        try listQuestions([InboxUITests.row("agent-avery", "Avery", signIn)])
        app = launch(page: "inbox")
        openQuestion("Sign in to analytics.northwind.example")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5))
        shot("decision-computer-voice")
    }

    func testAComputerQuestionShowsItsDesktop() throws {
        try listQuestions([InboxUITests.row("agent-avery", "Avery", signIn)])
        let server = ProcessInfo.processInfo.environment["NUPHOS_DESKTOP_URL"]
        app = launch(page: "agent", extra: ["-AppleInterfaceStyle", "Light"] + (server.map { ["-apiBaseURL", $0] } ?? []))
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        openQuestion("Sign in to analytics.northwind.example")

        let title = app.descendants(matching: .any)["computer.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "The question did not open")
        XCTAssertEqual(title.label, "Computer · Northwind Box")
        XCTAssertTrue(app.descendants(matching: .any)["computer.signInNote"].label.hasPrefix("You sign in on Northwind Box, and it stays signed in there."))
        for option in ["I'm done", "Skip"] { XCTAssertTrue(app.buttons[option].exists, "No \(option)") }
        let takeOver = app.buttons["computer.takeOver"]
        guard server != nil else {
            XCTAssertFalse(takeOver.isEnabled, "Take over is on with no desktop to show")
            shot("computer-offline")
            // I'm done answers the question, with or without a desktop on screen.
            app.buttons["I'm done"].tap()
            XCTAssertEqual(try answerBody(session: "agent-avery", request: "q-sign-in")["choices"] as? [String], ["I'm done"])
            return
        }
        XCTAssertTrue(app.descendants(matching: .any)["computer.liveMark"].waitForExistence(timeout: 20), "The desktop did not go live")
        shot("computer-waiting")
        takeOver.tap()
        XCTAssertTrue(app.descendants(matching: .any)["desktop.handOffStatus"].waitForExistence(timeout: 10), "Take over did not hand the desktop over")
        XCTAssertTrue(app.buttons["desktop.done"].exists, "No I'm done while in control")
        sleep(3) // its first frame, for the picture
        shot("computer-in-control")
        // Closing it hands it back unanswered: the card shows the desktop live again, and for how long it was held.
        app.buttons["Close desktop"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["computer.liveMark"].waitForExistence(timeout: 20), "The card's view did not come back")
        XCTAssertTrue(app.descendants(matching: .any)["computer.handedBack"].exists, "No handed-back line")
        shot("computer-handed-back")
        // I'm done while in control answers the question and closes the desktop; the question leaves.
        takeOver.tap()
        XCTAssertTrue(app.buttons["desktop.done"].waitForExistence(timeout: 10), "No I'm done while in control")
        app.buttons["desktop.done"].tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 10), "I'm done did not answer the question")
    }

    /// A computer that never answers is said to be offline in the card, with Try again, instead of spinning (#7710).
    /// With `NUPHOS_DESKTOP_URL` set to a host that accepts the socket and stays silent, that host is the offline computer.
    func testAnOfflineComputerSaysSoInItsCard() throws {
        try listQuestions([InboxUITests.row("agent-avery", "Avery", signIn)])
        let server = ProcessInfo.processInfo.environment["NUPHOS_DESKTOP_URL"]
        app = launch(page: "agent", extra: ["-AppleInterfaceStyle", "Light"] + (server.map { ["-apiBaseURL", $0] } ?? []))
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        openQuestion("Sign in to analytics.northwind.example")

        XCTAssertTrue(app.descendants(matching: .any)["computer.title"].waitForExistence(timeout: 10), "The question did not open")
        let message = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'offline'")).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 20), "The card kept spinning with no word about the computer being offline")
        XCTAssertTrue(app.buttons["Try again"].exists, "No Try again")
        XCTAssertFalse(app.buttons["computer.takeOver"].isEnabled, "Take over is on with no desktop to show")
        shot("computer-card-offline")
    }

    /// Take over in a Bot's chat opens the desktop full screen on an iPad too: beside the card,
    /// it was laid out inside it, off the top of the screen (#5557). Needs `NUPHOS_DESKTOP_URL`, as above.
    func testTakeOverInABotChatTakesTheScreen() throws {
        guard let server = ProcessInfo.processInfo.environment["NUPHOS_DESKTOP_URL"],
              UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("Needs a desktop server and an iPad")
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        addTeardownBlock { XCUIDevice.shared.orientation = .portrait }
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", signIn)],
                        asking: "Sign in to analytics.northwind.example",
                        extra: ["-page", "chats", "-AppleInterfaceStyle", "Light", "-apiBaseURL", server])
        openCard("Sign in to analytics.northwind.example")
        XCTAssertTrue(app.descendants(matching: .any)["computer.liveMark"].waitForExistence(timeout: 20), "The desktop did not go live")
        app.buttons["computer.takeOver"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["desktop.handOffStatus"].waitForExistence(timeout: 10), "Take over did not hand the desktop over")
        XCTAssertTrue(app.buttons["Close desktop"].isHittable, "The desktop is not on screen")
        shot("computer-in-control-wide")
    }

    /// Tasks that ask for the same screen list one card, the oldest, and answering it brings up no other.
    func testTasksAskingForOneScreenListOneCard() throws {
        func ask(_ site: String, _ minute: Int, display: Int) -> [String: Any] {
            signIn.merging(["id": "q-\(site)", "question": "Sign in to \(site).northwind.example", "askedAt": "2026-11-03T09:\(minute):00Z",
                            "desktop": ["deviceId": "box-demo", "display": display, "title": "Northwind Box"]]) { $1 }
        }
        try listQuestions([InboxUITests.row("agent-calendar", "Book the review", ask("calendar", 42, display: 2)),
                           InboxUITests.row("agent-files", "Collect the invoices", ask("files", 41, display: 3)),
                           InboxUITests.row("agent-avery", "Avery", signIn)])
        app = launch(page: "inbox")
        let oldest = listed("Sign in to analytics.northwind.example"), newer = listed("Sign in to calendar.northwind.example")
        let otherScreen = listed("Sign in to files.northwind.example")
        XCTAssertTrue(oldest.waitForExistence(timeout: 10), "The screen's oldest card is not listed")
        XCTAssertTrue(otherScreen.exists, "Another screen's card is not listed")
        XCTAssertFalse(newer.exists, "The screen has a second card")
        shot("one-card-per-screen")

        openQuestion("Sign in to analytics.northwind.example")
        XCTAssertTrue(app.buttons["I'm done"].waitForExistence(timeout: 5), "The question did not open")
        app.buttons["I'm done"].tap()
        XCTAssertEqual(try answerBody(session: "agent-avery", request: "q-sign-in")["choices"] as? [String], ["I'm done"])
        XCTAssertTrue(oldest.waitForNonExistence(timeout: 5), "The answered card stayed")
        XCTAssertTrue(otherScreen.waitForExistence(timeout: 5))
        XCTAssertFalse(newer.exists, "The newer card took its place")
    }

    private let signIn: [String: Any] = [
        "id": "q-sign-in", "category": "computer", "question": "Sign in to analytics.northwind.example",
        "body": "The dashboard asks for your own account. Sign in on the desktop, then choose I’m done.",
        "options": ["I'm done", "Skip"], "askedAt": "2026-11-03T09:40:00Z", "status": "open",
        "desktop": ["deviceId": "box-demo", "display": 2, "title": "Northwind Box"]]

    /// The question is its card's title in full: a long one wraps onto as many lines as it needs,
    /// with nothing cut, and a short one keeps its single line.
    static let longQuestion = "要不要現在刪掉 Acme Inc. 的 staging 叢集？它已經閒置三十天，每天大約花費四十美元，遷移完成後就沒有人再部署過，資料庫備份上週也確認可以還原，刪除後如果需要，可以在半小時內用現有設定重建一套相同的環境，要現在刪除嗎？"

    func testALongTitleWrapsInFull() throws {
        let short = "Roll out 1.4 to production?"
        try listQuestions([InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-long", "category": "approval", "question": Self.longQuestion, "body": "Idle since the migration.",
             "options": ["Delete", "Keep"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"]),
            InboxUITests.row(
            "agent-release", "Release notes",
            ["id": "q-short", "category": "approval", "question": short, "body": "CI passed on `main`.",
             "options": ["Ship it", "Wait for QA"], "askedAt": "2026-11-03T09:30:00Z", "status": "open"])])
        app = launch(page: "agent", extra: ["-AppleInterfaceStyle", "Light"])
        let inboxTab = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(inboxTab.waitForExistence(timeout: 10), "No Inbox tab")
        inboxTab.tap()

        let row = listed(Self.longQuestion)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The long question is not listed")
        row.tap()
        let title = app.staticTexts[wideInbox ? "inbox.title" : "question.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5), "The question did not open")
        shot("long-title")
        let detail = app.descendants(matching: .any)[wideInbox ? "inbox.body" : "question.context"]
        if wideInbox {
            XCTAssertEqual(title.label, Self.longQuestion)
            XCTAssertGreaterThan(title.frame.height, 100)
            app.navigationBars.buttons.firstMatch.tap()
        } else {
            XCTAssertEqual(title.label + detail.label, Self.longQuestion, "The sheet lost part of the question")
            XCTAssertGreaterThan(detail.frame.maxY - title.frame.minY, 100, "Long text should wrap")
            XCTAssertGreaterThan(detail.frame.minY, title.frame.maxY - 1)
            app.buttons["Close question"].tap()
        }
        let shortRow = listed(short)
        XCTAssertTrue(shortRow.waitForExistence(timeout: 5), "The short question is not listed")
        shortRow.tap()
        let shortTitle = app.staticTexts[wideInbox ? "inbox.title" : "question.title"]
        XCTAssertTrue(shortTitle.waitForExistence(timeout: 5), "The short question did not open")
        shot("short-title")
        XCTAssertLessThan(shortTitle.frame.height, 40, "The short question does not keep its one line")
    }

    /// In a Bot's chat the card's title wraps in full too.
    func testABotChatCardTitleWrapsInFull() throws {
        var task = deploy
        task["parentSessionId"] = "bot-release"
        var request = (task["inputRequests"] as? [[String: Any]])?.first ?? [:]
        // One sentence: the card's title ends at the first question mark, and the rest is its context.
        let asked = Self.longQuestion.replacingOccurrences(of: "？", with: "，")
        request["question"] = asked
        task["inputRequests"] = [request]
        try openBotChat(listing: [task], asking: asked, extra: ["-AppleInterfaceStyle", "Light"])
        shot("bot-chat-long-title")
        let title = decision(asked)
        XCTAssertEqual(title.label, asked, "The title is not the whole question")
        XCTAssertGreaterThan(title.frame.height, 80, "The long question is cut instead of wrapping")
    }

    /// An option says what it says: one too long for a line wraps onto as many as it needs,
    /// growing its pill, rather than being cut with an ellipsis (#3599). A short one keeps
    /// the single line it always had.
    func testLongOptionsWrapInsteadOfBeingCut() throws {
        let long = ["接受手機版改成全寬可換行的選項列表，桌面版維持原本的膠囊排列先不要動",
                    "接受手機版的做法，並且把桌面版的選項也一起改成同樣的全寬排列",
                    "手機版改成可以換行的膠囊，單行的高度與間距都保持現在的樣子"]
        let short = "先擱置"
        try listQuestions([InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-deploy", "category": "preference", "question": "選項的版面要怎麼調整？",
             "options": long + [short], "askedAt": "2026-11-03T09:40:00Z", "status": "open"])])
        app = launch(page: "agent")
        let inboxTab = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(inboxTab.waitForExistence(timeout: 10), "No Inbox tab")
        inboxTab.tap()
        openQuestion("選項的版面要怎麼調整？")

        let line = app.buttons[short]
        XCTAssertTrue(line.waitForExistence(timeout: 10), "The question did not open")
        shot("long-options")
        for option in long {
            let button = app.buttons[option]
            XCTAssertTrue(button.exists, "The option is not on the card")
            XCTAssertEqual(button.label, option, "The option does not carry its whole text")
            // Cut to one line, an option is as tall as the short one; wrapped, it is taller.
            XCTAssertGreaterThan(button.frame.height, line.frame.height,
                                 "“\(option)” is still one line, so it is cut with an ellipsis")
        }
        // Grown, not drawn over each other.
        for (above, below) in zip(long, long.dropFirst()) {
            XCTAssertLessThanOrEqual(app.buttons[above].frame.maxY, app.buttons[below].frame.minY + 1,
                                     "“\(above)” overlaps the option under it")
        }
    }

    /// Agents write `<img>` tags and put images in a table; each shows as an image, not as its
    /// source or URL.
    func testHtmlAndTableImagesShowTheImages() throws {
        // Preview mode blocks every other host, so the fixture serves the image.
        let image = "https://api.preview.invalid/media/wide.png"
        let png = try Data(contentsOf: live.deletingLastPathComponent().appending(path: "media/wide.png"))
        responses["GET /media/wide.png"] = ["status": 200, "bodyBase64": png.base64EncodedString(), "headers": ["Content-Type": "image/png"]]
        let body = "Tag:\n\n<img src=\"\(image)\" width=\"260\">\n\n| Design | Build |\n|---|---|\n| ![](\(image)) | <img src=\"\(image)\" width=\"120\"> |\n\nEnd."
        try listQuestions([InboxUITests.row(
            "agent-design", "Review the members sheet",
            ["id": "q-shots", "category": "approval", "question": "Does the members sheet match the design?",
             "body": body, "options": ["Looks good", "Needs changes"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"])])
        app = launch(page: "agent")
        let inboxTab = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(inboxTab.waitForExistence(timeout: 10), "No Inbox tab")
        inboxTab.tap()
        openQuestion("Does the members sheet match the design?")
        XCTAssertTrue(app.buttons["Looks good"].waitForExistence(timeout: 10), "The question did not open")

        if !wideInbox && app.buttons["Background"].waitForExistence(timeout: 3) { app.buttons["Background"].tap() }
        // Only a loaded image is a button that opens the viewer.
        let images = app.buttons.matching(NSPredicate(format: "label == %@", "Image"))
        XCTAssertTrue(images.element(boundBy: 2).waitForExistence(timeout: 15), "The three images did not load")
        XCTAssertGreaterThan(images.element(boundBy: 2).frame.height, 0)
        shot("html-and-table-images")
        for source in ["wide.png", "<img"] {
            let text = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", source)).firstMatch
            XCTAssertFalse(text.exists, "The body shows “\(source)” as text")
        }
    }

    private func listed(_ question: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND label == %@", "inbox.row", question)).firstMatch
    }

    private func launch(page: String? = nil, extra: [String] = [], env: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + (page.map { ["-page", $0] } ?? []) + extra
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": sent.path]
            .merging(env) { $1 }
        app.launch()
        return app
    }

    // MARK: - Fixture

    private let deploy: [String: Any] = InboxUITests.row(
        "agent-ops", "Release ops",
        ["id": "q-deploy", "category": "approval", "question": "Roll out 1.4 to production?",
         "body": "CI passed on `main`. The release adds **two migrations**, both backwards compatible.\n\n- Canary: 5% for 30 minutes\n- Rollback: `acme rollout undo`",
         "options": ["Ship it", "Wait for QA"], "askedAt": "2026-11-03T09:40:00Z", "status": "open"])
    /// A Bot's two: its group wears the Bot's face, with a divider between its rows.
    private let notes: [String: Any] = {
        var row = InboxUITests.row(
            "bot-release", "Release Lead",
            ["id": "q-notes", "category": "preference", "question": "Which tone should the 1.4 release notes take?",
             "body": "Drafts for both are in the release doc.",
             "options": ["Friendly", "Formal"], "askedAt": "2026-11-03T09:30:00Z", "status": "open"])
        row["inputRequests"] = (row["inputRequests"] as? [[String: Any]] ?? []) + [
            ["id": "q-blog", "category": "preference", "question": "Post the 1.4 release notes to the blog too?",
             "options": ["Yes", "No"], "askedAt": "2026-11-03T09:35:00Z", "status": "open"]]
        row["avatar"] = "05"
        return row
    }()
    private let staging: [String: Any] = InboxUITests.row(
        "agent-staging", "Check the staging cluster",
        ["id": "q-staging", "category": "preference", "question": "Which node pool should the staging cluster use?",
         "options": [], "askedAt": "2026-11-03T09:10:00Z", "status": "open"])

    private let plan: [String: Any] = InboxUITests.row(
        "agent-migrate", "Migrate staging",
        ["id": "q-plan", "category": "approval", "question": "Approve the plan \"Move staging to the new cluster\"?",
         "options": ["Approve", "Reject"], "planId": "p1", "askedAt": "2026-11-03T09:20:00Z", "status": "open"])

    private static func row(_ id: String, _ title: String, _ request: [String: Any]) -> [String: Any] {
        ["sessionId": id, "teamId": "64b5f1c2e4b0a1d2c3e4f5a6", "title": title, "firstMessage": title,
         "messageCount": 4, "createdAt": "2026-11-03T08:00:00Z", "lastActiveAt": "2026-11-03T09:40:00Z",
         "isOwner": true, "readOnly": false, "agentRuntime": "claude-code", "inputRequests": [request]]
    }

    private func listQuestions(_ rows: [[String: Any]]) throws {
        responses[pending] = ["status": 200, "body": ["conversations": rows, "parents": [], "nextCursor": NSNull(), "hasMore": false]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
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
