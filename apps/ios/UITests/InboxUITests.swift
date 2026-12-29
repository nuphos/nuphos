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
                                   ("agent-avery", "q-sign-in")] {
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

    /// An answer given on the card in a Bot's chat does not claim the Inbox.
    func testAChatCardAnswerDoesNotSayInbox() throws {
        let ask = (deploy["inputRequests"] as? [[String: Any]])?.first ?? [:]
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", ask)])
        app.buttons["Ship it"].firstMatch.tap()
        let body = try answerBody(session: "bot-release", request: "q-deploy")
        XCTAssertEqual(body["choices"] as? [String], ["Ship it"])
        XCTAssertNil(body["answeredIn"], "An answer in the chat says it was given in the Inbox")
    }

    /// #5969: a named chat the backend asks a Bot's questions in shows them, as its push says.
    func testANamedBotChatShowsTheBotsQuestion() throws {
        let ask = (deploy["inputRequests"] as? [[String: Any]])?.first ?? [:]
        try openBotChat(listing: [InboxUITests.row("bot-release", "Release Lead", ask)], named: true)
        shot("named-bot-chat")
        app.buttons["Ship it"].firstMatch.tap()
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

        XCTAssertTrue(app.buttons["Open wide.png"].waitForExistence(timeout: 15), "The cited image never showed")
        XCTAssertFalse(app.buttons["https://nuphos.ai/_reply-images/\(group)"].exists, "The citation showed as a link")
        shot("inbox-cited-file")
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
            XCTAssertTrue(app.buttons["Open wide.png"].waitForExistence(timeout: 15), "The attached image never showed")
            XCTAssertTrue(app.buttons["Open clip.mp4"].exists, "The attached video never showed")
            shot("inbox-question-files-\(style.lowercased())")
            app.terminate()
        }
        XCUIDevice.shared.appearance = .light
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")
        app.buttons["Open clip.mp4"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 10), "The video did not open in the viewer")
        XCTAssertTrue(app.descendants(matching: .any)["clip.mp4"].exists, "The viewer did not show the video")
        shot("inbox-question-video")
    }

    /// Snooze sets a question aside until one of its times: it leaves the list for the Snoozed section,
    /// which says when it comes back, and Unsnooze brings it back now. Dismiss asks for an optional
    /// reason for the agent, and is sent at once.
    func testSnoozesAndDismissesAQuestionInTheInbox() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/snooze"] = ["status": 200, "body": ["ok": true]]
        responses["POST /agent/conversations/bot-release/decisions/q-notes/resolve"] = ["status": 200, "body": ["ok": true]]
        app = launch(page: "inbox")
        openQuestion("Roll out 1.4 to production?")

        let snooze = app.buttons["Snooze"]
        let dismiss = app.buttons["Dismiss"]
        XCTAssertTrue(snooze.waitForExistence(timeout: 10), "No Snooze")
        XCTAssertTrue(dismiss.exists, "No Dismiss")
        XCTAssertFalse(app.buttons["Skip"].exists, "Skip is still offered")
        let wide = app.windows.firstMatch.horizontalSizeClass == .regular
        for button in [snooze, dismiss] {
            XCTAssertGreaterThanOrEqual(button.frame.height.rounded(), wide ? 40 : 44, "\(button.label) is too small to hit")
        }
        XCTAssertEqual(snooze.frame.minY, dismiss.frame.minY, accuracy: 1, "Snooze and Dismiss are not side by side")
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
        try listQuestions([snoozed, notes, staging])
        hour.tap()
        XCTAssertTrue(app.buttons["Friendly"].waitForExistence(timeout: 5), "The next question did not open")

        // Dismiss asks for a reason, which may be left out.
        app.buttons["Dismiss"].tap()
        let reason = app.textFields["Reason (optional)"].firstMatch
        XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
        reason.tap()
        reason.typeText("The drafts are not ready yet")
        shot("snooze-3-dismiss-reason")
        // Sent at once: the card closes on the dismissal rather than holding it back.
        app.buttons["Dismiss question"].tap()
        XCTAssertTrue(reason.waitForNonExistence(timeout: 5), "The dismissal still asks for a reason")
        let body = try sentBody("POST /agent/conversations/bot-release/decisions/q-notes/resolve")
        XCTAssertEqual(body["reason"] as? String, "The drafts are not ready yet")
        XCTAssertFalse(app.buttons["Undo"].exists, "The dismissal still offers Undo")
        var blog = notes
        blog["inputRequests"] = (notes["inputRequests"] as? [[String: Any]])?.filter { $0["id"] as? String == "q-blog" }
        try listQuestions([snoozed, blog, staging])

        // On iPhone the next question is open over the list: back to it.
        if !wide {
            XCTAssertTrue(app.staticTexts["Post the 1.4 release notes to the blog too?"].waitForExistence(timeout: 5),
                          "The next question did not open")
            app.navigationBars.buttons.firstMatch.tap()
        }
        let row = app.descendants(matching: .any).matching(identifier: "inbox.snoozed").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10) && row.isHittable, "No Snoozed section")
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
        XCTAssertEqual(row.label, "Link the migration guide? · Write the changelog", "The row does not name the Task that asked")
        XCTAssertFalse(app.staticTexts["Write the changelog"].exists, "The Bot's Task has a group of its own")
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
        app.buttons["Send answer"].firstMatch.tap()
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

    /// "Other…" and Dismiss's reason are one choice: only the last one tapped is open (#8851).
    func testOtherAndDismissOpenOneFieldAtATime() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/resolve"] = ["status": 200, "body": ["ok": true]]
        // Launched once in each theme, for the screenshots: `XCUIDevice.appearance` does not reach the app on CI.
        for theme in ["light", "dark"] {
            app = launch(page: "agent", extra: ["-appTheme", theme])
            app.tabBars.buttons["Inbox"].firstMatch.tap()
            openQuestion("Roll out 1.4 to production?")
            XCTAssertTrue(app.buttons["Other…"].waitForExistence(timeout: 10), "No Other…")
            let words = app.textFields["Your answer"].firstMatch
            let reason = app.textFields["Reason (optional)"].firstMatch

            app.buttons["Other…"].tap()
            XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
            words.typeText("After QA signs off")
            app.buttons["Dismiss"].tap()
            XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
            XCTAssertTrue(words.waitForNonExistence(timeout: 5), "Other…'s box is still open beside Dismiss's")
            reason.tap()
            reason.typeText("Shipped by hand")
            app.buttons["Other…"].tap()
            XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open its box again")
            XCTAssertTrue(reason.waitForNonExistence(timeout: 5), "Dismiss's box is still open beside Other…'s")
            XCTAssertEqual(words.value as? String, "After QA signs off", "The words typed were lost")
            shot("one-field-other-\(theme)")
            app.buttons["Dismiss"].tap()
            XCTAssertTrue(reason.waitForExistence(timeout: 5), "Dismiss does not open its field again")
            XCTAssertTrue(words.waitForNonExistence(timeout: 5), "Other…'s box is still open beside Dismiss's")
            XCTAssertEqual(reason.value as? String, "Shipped by hand", "The reason typed was lost")
            shot("one-field-dismiss-\(theme)")
        }

        app.buttons["Dismiss question"].tap()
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

    /// In a Bot's chat too, "Other…" asks for the answer in the card, not in the chat's composer.
    func testOtherAnswersInWordsInABotChat() throws {
        let ask = { (row: [String: Any]) in (row["inputRequests"] as? [[String: Any]])?.first ?? [:] }
        var own = InboxUITests.row("bot-release", "Release Lead", ask(deploy))
        own["inputRequests"] = [ask(deploy), ask(plan)]
        try openBotChat(listing: [own])
        XCTAssertEqual(app.buttons.matching(identifier: "Other…").count, 1, "Other… on the plan, or missing")
        let composerMics = mics.count
        shot("7-bot-chat")

        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(app.textFields["Your answer"].waitForExistence(timeout: 5),
                      "Other… does not ask for the answer in the card")
        XCTAssertEqual(mics.count, composerMics, "The card has a microphone beside the composer's")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "Replying to")).firstMatch.exists,
                       "The chat's composer quotes the question")
        shot("8-bot-chat-other-typed")
    }

    /// A Bot's chat shows a question as the Inbox does: the question as the heading under who asked,
    /// the options, "Other…" and "Dismiss" one row of the same pill in reading order, and "Show more" each a full
    /// touch target. Dismiss withdraws it unanswered; a chat offers no Snooze.
    func testABotChatCardLeadsWithTheQuestionAndDismisses() throws {
        responses["POST /agent/conversations/agent-ops/decisions/q-deploy/resolve"] = ["status": 200, "body": ["ok": true]]
        // Asked by a Task under the Bot, with more to read than four lines.
        var task = deploy
        task["parentSessionId"] = "bot-release"
        var request = (task["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["body"] = (1...8).map { "Finding \($0): the canary held for thirty minutes." }.joined(separator: "\n\n")
        task["inputRequests"] = [request]
        try openBotChat(listing: [task])
        shot("13-bot-chat-card")

        let heading = app.staticTexts["Roll out 1.4 to production?"]
        for label in ["Approval needed", "Decision needed", "From Release ops"] {
            XCTAssertFalse(app.staticTexts[label].exists || app.buttons[label].exists, "The card still shows “\(label)”")
        }
        XCTAssertEqual(app.buttons["botQuestion.source"].label, "Release ops", "The source line does not name who asked")
        let options = ["Ship it", "Wait for QA"].map { app.buttons[$0].frame }
        // Pills in reading order, left to right and then down, each the same height (#3468).
        XCTAssertTrue(options[0].minY < options[1].minY - 1 || (abs(options[0].minY - options[1].minY) <= 1 && options[0].minX < options[1].minX),
                      "The first option is not first")
        XCTAssertEqual(options[0].height, options[1].height, accuracy: 1, "The options are not one style")

        // Touch targets: 44pt, and "Show more" spans the body. A chat offers no Skip and no Snooze.
        XCTAssertFalse(app.buttons["Skip"].exists || app.buttons["Snooze"].exists, "The card offers Skip or Snooze")
        for label in ["Other…", "Dismiss"] {
            XCTAssertGreaterThanOrEqual(app.buttons[label].frame.height.rounded(), 44, "\(label) is too small to hit")
        }
        // "Other…" and "Dismiss" are buttons after the options, the same pill (#3468).
        for label in ["Other…", "Dismiss"] {
            XCTAssertEqual(app.buttons[label].frame.height, options[0].height, accuracy: 1, "\(label) is not the options' pill")
        }
        let other = app.buttons["Other…"].frame
        XCTAssertTrue(other.minY > options[1].minY + 1 || (abs(other.minY - options[1].minY) <= 1 && other.minX > options[1].maxX),
                      "Other… does not follow the options")
        let more = app.buttons["botQuestion.more"]
        XCTAssertGreaterThanOrEqual(more.frame.height.rounded(), 44, "Show more is too small to hit")
        XCTAssertGreaterThanOrEqual(more.frame.width, app.descendants(matching: .any)["botQuestion.body"].frame.width - 1, "Show more is not full-width")
        XCTAssertEqual(more.label, "Show more")
        more.tap()
        XCTAssertEqual(more.label, "Show less")
        // Once the expansion settles, the row sits under the whole body, not on it.
        let body = app.descendants(matching: .any)["botQuestion.body"]
        let settled = NSPredicate { _, _ in body.frame.maxY <= more.frame.minY + 1 }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: settled, object: nil)], timeout: 5),
                       .completed, "Show less is drawn over the body")
        sleep(1)
        shot("14-bot-chat-card-expanded")

        app.buttons["Dismiss"].tap()
        XCTAssertTrue(heading.waitForNonExistence(timeout: 5), "Dismiss left the question in the chat")
    }

    /// A question the agent withdraws leaves its Bot's open chat with the next read, and the
    /// question still open stays (#4175).
    func testAWithdrawnQuestionLeavesTheBotChat() throws {
        try openBotChat(listing: [notes], asking: "Post the 1.4 release notes to the blog too?")
        let withdrawn = app.staticTexts["Post the 1.4 release notes to the blog too?"]
        let kept = app.staticTexts["Which tone should the 1.4 release notes take?"]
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

        let field = app.secureTextFields["Paste the value"]
        let masked = field.waitForExistence(timeout: 10)
        shot("15-bot-chat-secret")
        XCTAssertTrue(masked, "No masked input for the secret in the Bot's chat")
        XCTAssertFalse(app.buttons["Answer in the task"].exists, "The secret is still sent to the task to be answered")
        XCTAssertEqual(app.buttons["botQuestion.source"].label, "Release ops", "The source line does not name who asked")
        XCTAssertTrue(app.buttons["Dismiss"].exists)

        field.tap()
        field.typeText("fixture-value")
        // Masked, not counted: on slower Macs typeText drops some of a secure field's characters.
        XCTAssertEqual(Set(field.value as? String ?? ""), ["•"], "The value is not masked")
        shot("16-bot-chat-secret-typed")
        app.buttons["Send securely"].tap()
        XCTAssertTrue(app.staticTexts["DEPLOY_TOKEN saved on the task's runtime."].waitForExistence(timeout: 10),
                      "The secret was not saved on the conversation that asked")
        XCTAssertFalse(app.buttons["Dismiss"].exists, "A saved secret can still be dismissed")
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

        XCTAssertTrue(app.buttons["inbox.source"].waitForExistence(timeout: 10), "The question did not open")
        let field = app.secureTextFields["Paste the value"]
        let masked = field.waitForExistence(timeout: 10)
        shot("18-inbox-secret")
        XCTAssertTrue(masked, "No masked input for the secret in the Inbox")
        XCTAssertEqual(mics.count, 0, "A secret has a microphone")
        XCTAssertFalse(app.staticTexts["Answer it in Release ops."].exists, "The secret is still sent to the task to be answered")

        field.tap()
        field.typeText("fixture-value")
        app.buttons["Send securely"].tap()
        XCTAssertTrue(app.staticTexts["DEPLOY_TOKEN saved on the task's runtime."].waitForExistence(timeout: 10),
                      "The secret was not saved on the conversation that asked")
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
        app.buttons["Dismiss question"].tap()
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
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 15), "The question is not in the Bot's chat")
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
        responses["GET /agent/credential-options"] = ["status": 200, "body": ["personalCredentials": []]]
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
        ops["inputRequests"] = [play, signIn, repo]
        try listQuestions([ops])
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(listed("Select a Google Cloud account so I can read the release bucket.").waitForNonExistence(timeout: 10),
                      "The answered question is still listed")
        shot("4-answered-leaves")

        // No connector names Play Console: its options and words, never a picker that can't answer it.
        openQuestion("How should I handle Android releases stuck in Play review?")
        XCTAssertTrue(app.buttons["I'll check the Publishing overview"].waitForExistence(timeout: 5),
                      "A question naming no provider hides its options")
        XCTAssertFalse(app.buttons["Choose credentials"].exists, "A question naming no provider offers a picker that can't answer it")
        shot("5-no-provider-options")
        app.buttons["Other…"].firstMatch.tap()
        let field = app.textFields["Your answer"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "A question naming no provider can't be answered in words")
        field.typeText("Check the review status by hand and tell me")
        shot("6-no-provider-typed")
        // Answered first: the app hides it at once, so a poll can't take the card before the tap (#4295).
        app.buttons["Send answer"].firstMatch.tap()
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
        ops["inputRequests"] = [repo]
        try listQuestions([ops])
        XCTAssertTrue(listed("Sign in to GitHub once on the Mac mini, then pick Signed in").waitForNonExistence(timeout: 10),
                      "The answered question is still listed")

        // Words only, under a markdown body: the question stays in view above its answers.
        openQuestion("Which repo gets the windows-signing environment?")
        let title = app.staticTexts["Which repo gets the windows-signing environment?"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5) && title.isHittable, "The question is hidden")
        XCTAssertTrue(app.textFields["Your answer"].firstMatch.waitForExistence(timeout: 5), "A words-only question can't be answered")
        // The answers sit at the bottom, under the question, not over it.
        XCTAssertGreaterThan(app.buttons["Dismiss"].firstMatch.frame.minY, app.frame.height * 0.7, "The answers cover the question")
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
        XCTAssertTrue(app.buttons["Other…"].exists && app.buttons["Snooze"].exists && app.buttons["Dismiss"].exists)
        XCTAssertFalse(app.buttons["Skip"].exists, "Skip is still offered")
        XCTAssertFalse(app.buttons["question.send"].exists, "A single-select is answered by its option")
        shot("13-inbox-single-select")

        openQuestion("Which regions ship today?")
        XCTAssertTrue(app.buttons["us-east"].waitForExistence(timeout: 10), "No options")
        shot("14-inbox-multi-select")
        let send = app.buttons["question.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "No Send for the picks")
        XCTAssertEqual(send.label, "Answer 1 more", "Send does not say what is left")
        XCTAssertTrue(app.buttons["us-east"].exists && app.buttons["Other…"].exists && app.buttons["Dismiss"].exists,
                      "The multi-select is not the single-select's capsules")
        XCTAssertFalse(app.textFields["Your answer"].exists, "The text box shows before Other…")
        XCTAssertFalse(app.buttons["Send answer"].exists, "The multi-select is still a form")
        XCTAssertFalse(send.isEnabled, "Send before anything is picked")
        // The footer, Snooze, Dismiss and Send, is pinned to the bottom on iPhone.
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertGreaterThan(app.buttons["Dismiss"].firstMatch.frame.minY, app.frame.height * 0.7,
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
        XCTAssertTrue(send.isEnabled)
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

        // By label: the card's own identifier covers those inside it.
        let send = app.buttons["question.send"]
        XCTAssertTrue(send.exists && !send.isEnabled, "Send before every question is answered")
        XCTAssertEqual(send.label, "Answer 3 more")
        app.buttons["us-east"].tap()
        app.buttons["eu-west"].tap()
        app.buttons["Keep it for a week"].tap()
        XCTAssertEqual(send.label, "Answer 1 more")
        XCTAssertFalse(app.buttons["Reply…"].exists, "A form question with no options still asks for Reply…")
        let note = app.textFields["Your answer"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5), "No text box for the question with no options")
        note.tap()
        note.typeText("Mention the new region picker.")
        XCTAssertTrue(send.isEnabled && send.label == "Send")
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

        // The bug itself first, so the parent fails here rather than on this change's own controls.
        other.element(boundBy: 1).tap()
        let fields = app.textFields.matching(identifier: "Your answer")
        XCTAssertTrue(fields.element(boundBy: 1).waitForExistence(timeout: 5), "The second Other… does not open its own box")
        XCTAssertEqual(fields.element(boundBy: 0).value as? String, "ap-south", "The first answer was lost")
        fields.element(boundBy: 1).typeText("Next Monday")
        let send = app.buttons["question.send"]
        XCTAssertTrue(send.isEnabled && send.label == "Send")
        XCTAssertTrue(send.isHittable, "Send is hidden")
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "No keyboard")
            XCTAssertLessThan(send.frame.maxY, app.keyboards.firstMatch.frame.minY, "Send is under the keyboard")
        }
        shot("19-inbox-two-questions-both-other")

        send.tap()
        let body = try answerBody(session: "agent-ops", request: "q-two")
        let answers = try XCTUnwrap(body["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.map { $0["text"] as? String }, ["ap-south", "Next Monday"])
    }

    // MARK: - Voice input

    private var words: XCUIElement { app.textFields["Your answer"].firstMatch }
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

    private func expectWords(_ text: String, in field: XCUIElement? = nil, _ message: String) {
        let holds = expectation(for: NSPredicate(format: "exists == true AND value == %@", text), evaluatedWith: field ?? words)
        XCTAssertEqual(XCTWaiter.wait(for: [holds], timeout: 10), .completed, message)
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
        let mic = mics.firstMatch, send = app.buttons["Send answer"].firstMatch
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

        voice(says: said("for QA", after: 3000))
        try listQuestions([deploy])
        startRecording(app, mic: mics.firstMatch, stop: finish)
        sendTake.tap()
        app.buttons["Cancel voice input"].tap()
        Thread.sleep(forTimeInterval: 4)
        expectWords("Wait", "A take cancelled after ↑ changed what was typed")
        XCTAssertEqual(answersSent(), 0, "A take cancelled after ↑ was sent")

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
        expectReachable([mics.firstMatch, app.buttons["Send answer"].firstMatch])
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
        XCTAssertTrue(app.buttons["Dismiss"].waitForExistence(timeout: 10))
        app.buttons["Dismiss"].firstMatch.tap()
        XCTAssertTrue(app.textFields["Reason (optional)"].waitForExistence(timeout: 5), "Dismiss does not ask for a reason")
        XCTAssertEqual(mics.count, 0, "A dismissal's reason has a microphone")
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
        startRecording(app, mic: mics.element(boundBy: 0), stop: finish)
        finish.tap()
        app.buttons["eu-west"].firstMatch.tap()
        XCTAssertTrue(finish.waitForNonExistence(timeout: 5), "The take goes on without its box")
        Thread.sleep(forTimeInterval: 2.5)
        XCTAssertEqual(words.value as? String, "next Monday", "What was said went to another question")
        XCTAssertEqual(answersSent(), 0, "A take was sent by itself")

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
        expectWords("ap-south", "↑ did not put what was said in its box")
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(answersSent(), 0, "↑ sent a form with a question left")

        voice(says: said("next Monday"))
        try listQuestions([rollout])
        other.element(boundBy: 1).tap()
        XCTAssertTrue(mics.element(boundBy: 1).waitForExistence(timeout: 5), "The second Other… has no microphone")
        startRecording(app, mic: mics.element(boundBy: 1), stop: finish)
        sendTake.tap()
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.map { $0["text"] as? String }, ["ap-south", "next Monday"])
        XCTAssertEqual(answersSent(), 1, "The form was sent more than once")
    }

    /// A multi-select's Send waits for the take: what was typed is not sent without what is being said.
    func testAMultiSelectWaitsForItsDictation() throws {
        voice(says: said("the freeze ends", after: 6000))
        try openForVoice([InboxUITests.row(
            "agent-rollout", "Rollout plan",
            ["id": "q-today", "category": "preference", "question": "Which regions ship today?",
             "options": ["us-east", "eu-west", "ap-south"], "multiSelect": true,
             "askedAt": "2026-11-03T09:41:00Z", "status": "open"])], "Which regions ship today?")
        try expectSendWaitsForTheTake("multi-select")
        let body = try answerBody(session: "agent-rollout", request: "q-today")
        XCTAssertEqual(body["text"] as? String, "Wait until the freeze ends")
    }

    /// Several questions' Send waits for the take too, once every question is answered.
    func testSeveralQuestionsWaitForTheirDictation() throws {
        voice(says: said("the freeze ends", after: 6000))
        try openForVoice([InboxUITests.row(
            "agent-ops", "Release ops",
            ["id": "q-two", "category": "preference", "question": "How should the rollout go?",
             "questions": [
                ["question": "Which region goes first?", "options": ["us-east", "eu-west"]],
                ["question": "When should it start?", "options": ["Today", "Tomorrow"]],
             ],
             "askedAt": "2026-11-03T09:40:00Z", "status": "open"])], "How should the rollout go?")
        XCTAssertTrue(app.buttons["Today"].waitForExistence(timeout: 10), "No options")
        app.buttons["Today"].firstMatch.tap()
        try expectSendWaitsForTheTake("several")
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.first?["text"] as? String, "Wait until the freeze ends")
        XCTAssertEqual(answers.last?["choices"] as? [String], ["Today"])
    }

    /// Return in another question's box waits for the take as Send does, then sends as before.
    func testReturnInAnotherQuestionWaitsForTheDictation() throws {
        voice(says: said("the freeze ends", after: 8000))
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
        expectWords("Wait until the freeze ends", in: fields.element(boundBy: 0), "What was said did not join what was typed")
        XCTAssertEqual(answersSent(), 0, "Return left out what was being transcribed")

        fields.element(boundBy: 1).tap()
        fields.element(boundBy: 1).typeText("\n")
        let answers = try XCTUnwrap(answerBody(session: "agent-ops", request: "q-two")["questions"] as? [[String: Any]])
        XCTAssertEqual(answers.map { $0["text"] as? String }, ["Wait until the freeze ends", "Next Monday"])
        XCTAssertEqual(answersSent(), 1, "The form was sent more than once")
    }

    /// On an open form: types under the first "Other…", records, and taps the footer's Send while it
    /// records and while it is transcribed. Then the take is cancelled, and the next one sent.
    private func expectSendWaitsForTheTake(_ name: String) throws {
        let send = app.buttons["question.send"]
        let other = app.buttons["Other…"].firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 10), "No Other…")
        other.tap()
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Other… does not open a text box")
        words.typeText("Wait until")
        XCTAssertTrue(send.isEnabled && send.label == "Send", "The form is not ready to send")

        startRecording(app, mic: mics.firstMatch, stop: finish)
        shot("voice-\(name)-send-waits")
        // By its place, as a finger taps it, whether or not it is enabled.
        let place = send.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        place.tap()
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(answersSent(), 0, "Send left out what was being said")
        XCTAssertFalse(send.isEnabled, "Send can be tapped while a take is recorded")
        XCTAssertTrue(app.buttons["Snooze"].isEnabled && app.buttons["Dismiss"].isEnabled, "Snooze or Dismiss waits for the take")
        app.buttons["Cancel voice input"].tap()
        expectWords("Wait until", "A cancelled take changed what was typed")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5), "Send stays off after a cancelled take")

        startRecording(app, mic: mics.firstMatch, stop: finish)
        finish.tap()
        place.tap()
        XCTAssertTrue(app.buttons["Cancel voice input"].exists, "The transcription ended before Send was tapped")
        XCTAssertFalse(send.isEnabled, "Send can be tapped while a take is transcribed")
        expectWords("Wait until the freeze ends", "What was said did not join what was typed")
        XCTAssertEqual(answersSent(), 0, "Send left out what was being transcribed")
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: 5), "Send stays off after the take")
        shot("voice-\(name)-send-ready")
        send.tap()
    }

    /// Words still on the way when another question opens reach neither question.
    func testLeavingAQuestionEndsItsDictation() throws {
        voice(says: said("for the wrong question", after: 3000))
        try openForVoice([deploy, staging], "Roll out 1.4 to production?")
        app.buttons["Other…"].firstMatch.tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "No microphone in the Inbox's text box")
        startRecording(app, mic: mics.firstMatch, stop: finish)
        finish.tap()
        openQuestion("Which node pool should the staging cluster use?")
        XCTAssertTrue(words.waitForExistence(timeout: 5), "No text box without options")
        words.tap()
        words.typeText("spot")
        Thread.sleep(forTimeInterval: 4)
        XCTAssertEqual(words.value as? String, "spot", "What was said went to another question")
        XCTAssertEqual(answersSent(), 0, "A take was sent by itself")

        // Left while it records: the microphone is free for a take of its own afterwards.
        startRecording(app, mic: mics.firstMatch, stop: finish)
        openQuestion("Roll out 1.4 to production?")
        XCTAssertTrue(app.buttons["Other…"].waitForExistence(timeout: 5))
        XCTAssertFalse(finish.exists, "The take followed to another question")
        app.buttons["Other…"].firstMatch.tap()
        startRecording(app, mic: mics.firstMatch, stop: finish)
        app.buttons["Cancel voice input"].tap()
        XCTAssertTrue(mics.firstMatch.waitForExistence(timeout: 5), "Cancel did not end voice input")
    }

    /// Its row in the list; wide, it may already be open beside it.
    private func openQuestion(_ question: String) {
        let back = app.navigationBars.buttons.firstMatch
        if !listed(question).waitForExistence(timeout: 2), back.exists { back.tap() }
        listed(question).tap()
    }

    /// A computer question shows that computer live, Take over, and where the sign-in stays (#4977).
    /// Offline, no desktop answers, so Take over waits for the picture. With `NUPHOS_DESKTOP_URL` set
    /// to a desktop server, the run shows it live instead.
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
        XCTAssertTrue(app.descendants(matching: .any)["computer.liveMark"].waitForExistence(timeout: 20), "The desktop did not go live")
        app.buttons["computer.takeOver"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["desktop.handOffStatus"].waitForExistence(timeout: 10), "Take over did not hand the desktop over")
        XCTAssertTrue(app.buttons["Close desktop"].isHittable, "The desktop is not on screen")
        shot("computer-in-control-wide")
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
        let title = app.staticTexts["inbox.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5), "The question did not open")
        shot("long-title")
        XCTAssertEqual(title.label, Self.longQuestion, "The title is not the whole question")
        XCTAssertGreaterThan(title.frame.height, 100, "The long question is cut instead of wrapping")
        XCTAssertGreaterThan(app.descendants(matching: .any)["inbox.body"].frame.minY, title.frame.maxY - 1, "The body is not under the title")

        app.navigationBars.buttons.firstMatch.tap()
        let shortRow = listed(short)
        XCTAssertTrue(shortRow.waitForExistence(timeout: 5), "The short question is not listed")
        shortRow.tap()
        let shortTitle = app.staticTexts["inbox.title"]
        XCTAssertTrue(shortTitle.waitForExistence(timeout: 5), "The short question did not open")
        shot("short-title")
        XCTAssertLessThan(shortTitle.frame.height, 40, "The short question does not keep its one line")
    }

    /// In a Bot's chat the card's title wraps in full too.
    func testABotChatCardTitleWrapsInFull() throws {
        var task = deploy
        task["parentSessionId"] = "bot-release"
        var request = (task["inputRequests"] as? [[String: Any]])?.first ?? [:]
        request["question"] = Self.longQuestion
        task["inputRequests"] = [request]
        try openBotChat(listing: [task], asking: Self.longQuestion, extra: ["-AppleInterfaceStyle", "Light"])
        shot("bot-chat-long-title")
        let title = app.staticTexts["botQuestion.title"]
        XCTAssertEqual(title.label, Self.longQuestion, "The title is not the whole question")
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
