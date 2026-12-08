import XCTest

/// Bots and Tasks list what the Desktop sidebar lists (#2703): a Bot's chat
/// is named after the Bot and carries what the Bot dispatched, which Tasks
/// leaves out. Uses a copy of the offline chats fixture with its own rows.
final class BotsAndTasksListUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private var live: URL!
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "bots-tasks-live-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let bots = [
            Self.row("bot-lead", "Release Lead", at: "09:00", avatar: "05-rembrandt")
                .merging(["instructions": "Ship the 2.4 release. Ask before tagging."]) { $1 },
            Self.row("bot-docs", "Docs Bot", at: "09:00", avatar: "02-leonardo"),
            Self.row("bot-triage", "Triage Bot", at: "09:00", avatar: "07-ada"),
            // Has dispatched nothing.
            Self.row("bot-notes", "Notes Bot", at: "09:00", avatar: "13-shakespeare"),
            // Opened by a Task, still a Bot of its own.
            Self.row("bot-helper", "Helper Bot", at: "09:20", parent: "agent-ops", avatar: "07-ada"),
        ]
        let history = bots + [
            Self.row("agent-ops", "Release ops", at: "09:00"),
            Self.row("agent-rollout", "Roll out to staging", at: "09:50", parent: "agent-ops"),
            Self.row("agent-staging", "Check the staging cluster", at: "09:30", question: "Scale the staging pool?"),
            // Unread, as is a Bot chat and the group: the lists show both kinds of row.
            Self.row("agent-notes", "Write the changelog", at: "09:40").merging(["readSeq": 1]) { $1 },
            // A teammate's: I take part in one, and only read the other (#3686).
            Self.teammates(Self.row("agent-review", "Review the migration", at: "09:35"), canArchive: true),
            Self.teammates(Self.row("agent-offsite", "Plan the offsite", at: "09:34"), canArchive: false),
            // What the Bots dispatched, at any depth: listed under Bots, never in Tasks.
            Self.row("agent-ci", "Check the CI flake", at: "09:45", parent: "bot-lead", question: "Retry the flaky iOS job?"),
            Self.row("agent-rerun", "Rerun the iOS job", at: "09:46", parent: "agent-ci"),
            // Newer than the waiting Task, but listed after it in the Bot's details.
            Self.row("agent-deploy", "Deploy to staging", at: "09:47", parent: "bot-lead", working: true),
            Self.row("agent-tag", "Tag the release", at: "09:58", parent: "bot-lead"),
            Self.row("agent-links", "Fix broken links", at: "09:44", parent: "bot-docs", working: true),
            Self.row("agent-logs", "Collect crash logs", at: "09:21", parent: "bot-helper"),
        ]
        let chats = [
            // Named before the Bot was renamed: the row shows the Bot's name.
            Self.chat("chat-lead", "release-lead-old", at: "09:55", faces: [Self.face("bot-lead", "Release Lead", "05-rembrandt")],
                      message: Self.longPost),
            Self.chat("chat-docs", "", at: "09:52", faces: [Self.face("bot-docs", "Docs Bot", "02-leonardo")]).merging(["readSeq": 1]) { $1 },
            Self.chat("chat-notes", "", at: "09:51", faces: [Self.face("bot-notes", "Notes Bot", "13-shakespeare")]),
            // Triage Bot is in this group chat, so it has no row of its own.
            Self.chat("chat-group", "", at: "09:48", faces: [["id": "u-ana", "name": "Ana"], Self.face("bot-triage", "Triage Bot", "07-ada")],
                      group: true, agents: ["bot-triage"]).merging(["readSeq": 1]) { $1 },
        ]
        responses["GET /agent/conversations"] = Self.page(history)
        responses["GET /agent/conversations?bots=true"] = Self.page(bots)
        responses["GET /agent/conversations?kind=channel"] = Self.page(chats)
        responses["GET /agent/conversations?pendingDecision=true"] = Self.page([])
        responses["GET /agent/triggers"] = ["status": 200, "body": [] as [Any]]
        // Release Lead's chat, so its page shows a conversation under the state line.
        var lead = try XCTUnwrap(responses["GET /agent/conversations/chat-release"] as? [String: Any])
        var body = try XCTUnwrap(lead["body"] as? [String: Any])
        body["sessionId"] = "chat-lead"
        body["title"] = ""
        body["botId"] = "bot-lead"
        body["faces"] = [Self.face("bot-lead", "Release Lead", "05-rembrandt")]
        body["timelineEvents"] = [] as [Any]
        body["messages"] = [
            Self.post("p1", from: ["type": "user", "id": "507f1f77bcf86cd799439011", "displayName": "You"], text: "Get the 2.4 release ready."),
            Self.post("p2", from: ["type": "agent", "id": "bot-lead", "displayName": "Release Lead"],
                      text: "On it. I asked a Task to check the CI flake and another to deploy to staging."),
        ]
        body["messageCount"] = 2
        lead["body"] = body
        responses["GET /agent/conversations/chat-lead"] = lead
        responses["GET /agent/conversations/chat-lead/agents"] = ["status": 200, "body": ["agents": [
            ["sessionId": "bot-lead", "title": "Release Lead", "ownerId": "507f1f77bcf86cd799439011"]]]]
        responses["PATCH /agent/conversations/bot-lead/instructions"] = ["status": 200, "body": ["instructions": "Ship 2.4 on Thursday."]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testBotsListWhatTheirBotsDispatched() throws {
        launch(page: "chats")
        let lead = app.staticTexts["Release Lead"].firstMatch
        XCTAssertTrue(lead.waitForExistence(timeout: 10), "The Bot's chat is not named after the Bot")
        XCTAssertFalse(app.staticTexts["release-lead-old"].exists, "The Bot's chat kept its own name")
        // The question stays in the Inbox; the row keeps previewing the newest post, on two lines (#4508).
        XCTAssertFalse(app.staticTexts["Needs your input: Retry the flaky iOS job?"].exists, "A dispatched question took over the Bot's preview")
        let preview = app.staticTexts[Self.longPost].firstMatch
        XCTAssertTrue(preview.exists, "The Bot's chat row hides its newest post while a question is open")
        // Every preview holds two lines, so a short post keeps the row's pitch.
        let line = lead.frame.height
        XCTAssertGreaterThan(preview.frame.height, line * 1.5, "The preview is cut to one line")
        XCTAssertLessThan(preview.frame.height, line * 2.5, "The preview runs past two lines")
        XCTAssertEqual(app.staticTexts["On it."].firstMatch.frame.height, preview.frame.height, accuracy: 1, "A short preview does not hold two lines")
        // Its chat shows no typing for a dispatched turn, so neither does its row (#3522).
        XCTAssertFalse(app.descendants(matching: .any)["Docs Bot is thinking"].exists, "A dispatched turn shows typing dots on a chat that isn't typing")
        XCTAssertTrue(app.staticTexts["On it."].exists, "The Bot's chat row hides its latest message")
        XCTAssertTrue(app.staticTexts["New Group Chat"].exists, "An untitled group chat is not named as one")
        XCTAssertFalse(app.staticTexts["Triage Bot"].exists, "A Bot in a chat still has a row of its own")
        XCTAssertTrue(app.staticTexts["Helper Bot"].exists, "A Bot opened by a Task is not listed as a Bot")
        shot("1-bots")
    }

    /// A Bot row ends with its time, unread dot and chevron: no control expands
    /// what the Bot dispatched into the list (#3592). Those open from the Bot's page.
    func testBotRowsHaveNoExpandControl() throws {
        launch(page: "chats")
        XCTAssertTrue(app.staticTexts["Release Lead"].firstMatch.waitForExistence(timeout: 10), "Bots did not load")
        let expand = app.buttons.matching(NSPredicate(format: "label ENDSWITH 'sub-tasks'"))
        XCTAssertEqual(expand.count, 0, "A Bot row has a control that expands its Tasks")
        for thread in ["Check the CI flake", "Rerun the iOS job", "Fix broken links", "Collect crash logs"] {
            XCTAssertFalse(app.staticTexts[thread].exists, "\(thread) is listed under Bots")
        }
        shot("2-bots-flat")
    }

    /// A Bot with no chat yet ends like every other row, with the chevron after
    /// its time, so its time lines up with theirs (#3614).
    func testABotWithNoChatEndsLikeTheOtherRows() throws {
        launch(page: "chats")
        let lead = app.staticTexts["Release Lead"].firstMatch
        XCTAssertTrue(lead.waitForExistence(timeout: 10), "Bots did not load")
        let helper = app.staticTexts["Helper Bot"].firstMatch
        XCTAssertTrue(helper.exists, "The Bot with no chat is not listed")
        // A row's time is the rightmost text on its title's line.
        func timeEdge(_ title: XCUIElement) -> CGFloat {
            app.staticTexts.allElementsBoundByIndex
                .filter { abs($0.frame.midY - title.frame.midY) < 8 }
                .map(\.frame.maxX).max() ?? 0
        }
        XCTAssertEqual(timeEdge(helper), timeEdge(lead), accuracy: 2, "The Bot with no chat ends further right than the other rows")
        shot("3-bot-without-chat")
    }

    /// A Bot's page says what its Tasks are doing and opens them (#2983). The state sits
    /// under the Bot's name, the name opens Bot details with the Bot's own Task and what it
    /// dispatched, waiting ones first, and Back from one of those returns to the Bot.
    /// The Bot's own Task button is covered by `BotPinsUITests`, whose fixture can open it.
    func testBotPageShowsAndOpensWhatItDispatched() throws {
        launch(page: "chats")
        let notes = app.staticTexts["Notes Bot"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 10), "Bots did not load")
        notes.tap()
        let name = app.buttons["bot-details-entry"]
        XCTAssertTrue(name.waitForExistence(timeout: 10), "The Bot's name opens nothing")
        XCTAssertFalse(["needs input", "running"].contains { name.label.contains($0) }, "A Bot with nothing waiting or running shows a state: \(name.label)")
        shot("3-bot-no-tasks")
        app.navigationBars.buttons.firstMatch.tap()

        let lead = app.staticTexts["Release Lead"].firstMatch
        XCTAssertTrue(lead.waitForExistence(timeout: 10))
        lead.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertTrue(name.label.hasSuffix("1 needs input · 1 running"), "No state under the Bot's name: \(name.label)")
        // Once the chat and its agents have loaded, so the header and posts show the Bot's face.
        _ = app.buttons["Release Lead"].waitForExistence(timeout: 5)
        sleep(2)
        shot("4-bot-state")

        name.tap()
        let rows = app.buttons.matching(NSPredicate(format: "identifier == 'summary.task'"))
        let waiting = rows.matching(NSPredicate(format: "label BEGINSWITH 'Check the CI flake'")).firstMatch
        let running = rows.matching(NSPredicate(format: "label BEGINSWITH 'Deploy to staging'")).firstMatch
        let idle = rows.matching(NSPredicate(format: "label BEGINSWITH 'Tag the release'")).firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 5), "Bot details does not list what the Bot dispatched")
        XCTAssertLessThan(waiting.frame.minY, running.frame.minY, "A Task waiting for you is not listed first")
        XCTAssertLessThan(running.frame.minY, idle.frame.minY, "A running Task is not listed before an idle one")
        shot("5-bot-details")

        waiting.tap()
        XCTAssertTrue(app.buttons["agent-summary-button"].waitForExistence(timeout: 10), "The dispatched Task did not open")
        shot("6-task-open")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 10), "Back from a dispatched Task did not return to the Bot")
        shot("7-back-to-bot")
    }

    /// Rows keep one rhythm, as the list design sets it: the text starts after the
    /// state gutter and 45pt avatar, a Bot row holds two preview lines and a Task
    /// row one meta line, so every row of a page has the same pitch.
    func testRowsKeepTheListRhythm() throws {
        launch(page: "chats")
        let lead = app.staticTexts["Release Lead"].firstMatch
        XCTAssertTrue(lead.waitForExistence(timeout: 10), "Bots did not load")
        let docs = app.staticTexts["Docs Bot"].firstMatch
        XCTAssertEqual(lead.frame.minX, 84, accuracy: 2, "A Bot's title does not start after the gutter and avatar")
        XCTAssertEqual(docs.frame.minY - lead.frame.minY, 86.67, accuracy: 3, "Bot rows do not keep their pitch")

        app.terminate()
        launch(page: "agent")
        let ops = app.staticTexts["Release ops"].firstMatch
        XCTAssertTrue(ops.waitForExistence(timeout: 10), "Tasks did not load")
        let rollout = app.staticTexts["Roll out to staging"].firstMatch
        XCTAssertEqual(ops.frame.minX, 84, accuracy: 2, "A Task's title does not start after the gutter and avatar")
        XCTAssertEqual(rollout.frame.minX - ops.frame.minX, 32, accuracy: 2, "A thread is not indented one level")
        XCTAssertEqual(rollout.frame.minY - ops.frame.minY, 66.67, accuracy: 3, "Task rows do not keep their pitch")
    }

    func testTasksLeaveOutBotsAndWhatTheyDispatched() throws {
        launch(page: "agent")
        let staging = app.staticTexts["Check the staging cluster"].firstMatch
        XCTAssertTrue(staging.waitForExistence(timeout: 10), "Tasks did not load")
        for gone in ["Release Lead", "Docs Bot", "Helper Bot", "Check the CI flake", "Rerun the iOS job", "Fix broken links", "Collect crash logs"] {
            XCTAssertFalse(app.staticTexts[gone].exists, "\(gone) is listed in Tasks")
        }
        // Rows that need the viewer first, then each family by its newest activity: the rollout lifts Release ops.
        let ops = app.staticTexts["Release ops"].firstMatch
        let review = app.staticTexts["Review the migration"].firstMatch
        XCTAssertLessThan(staging.frame.minY, ops.frame.minY)
        XCTAssertLessThan(ops.frame.minY, review.frame.minY)
        XCTAssertTrue(app.descendants(matching: .any)["Needs your input"].exists, "The waiting Task has no mark")
        shot("3-tasks")
    }

    /// Someone else in a teammate's Task archives it for themselves from its row (#3686): by a swipe…
    func testTeammatesTaskIsArchivedFromItsSwipe() throws {
        teammatesTask("Review the migration").swipeLeft()
        XCTAssertTrue(app.buttons["Archive"].waitForExistence(timeout: 5), "A Task I take part in offers no Archive")
        shot("4-teammates-task-swipe")
    }

    /// …or from its menu.
    func testTeammatesTaskIsArchivedFromItsMenu() throws {
        teammatesTask("Review the migration").press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Archive"].waitForExistence(timeout: 5), "Its menu offers no Archive")
        shot("5-teammates-task-menu")
    }

    /// A teammate's Task I only read is not mine to archive. Its menu, as it has no swipe actions.
    func testTeammatesTaskIOnlyReadOffersNoArchive() throws {
        teammatesTask("Plan the offsite").press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Watch"].waitForExistence(timeout: 5), "Its menu did not open")
        XCTAssertFalse(app.buttons["Archive"].exists, "A Task I only read offers Archive")
    }

    private func teammatesTask(_ title: String) -> XCUIElement {
        launch(page: "agent")
        let row = app.staticTexts[title].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Tasks did not load")
        return row
    }

    /// What the Inbox opens, as a notification does, lands over the list that has it (#2964): Tasks
    /// lists no Bot nor what one dispatched, so those go back to Bots, never to a Tasks page without them.
    func testWhatTheInboxOpensReturnsToItsList() throws {
        var responses = try JSONSerialization.jsonObject(with: Data(contentsOf: live)) as! [String: Any]
        let pending = [Self.row("bot-lead", "Release Lead", at: "09:00", avatar: "05-rembrandt", question: "Ship 2.4 today?"),
                       Self.row("agent-ci", "Check the CI flake", at: "09:45", parent: "bot-lead", question: "Retry the flaky iOS job?"),
                       Self.row("agent-staging", "Check the staging cluster", at: "09:30", question: "Scale the staging pool?")]
        responses["GET /agent/conversations?pendingDecision=true"] = Self.page(pending)
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)

        for (question, list) in [("Ship 2.4 today?", "Bots"), ("Retry the flaky iOS job?", "Bots"), ("Scale the staging pool?", "Tasks")] {
            launch(page: "inbox")
            // The home tabs show over a list and leave the screen when a chat is open on top of it.
            let menu = app.buttons.matching(NSPredicate(format: "label == 'Tasks' AND identifier != 'BackButton'")).firstMatch
            let row = app.descendants(matching: .any)
                .matching(NSPredicate(format: "identifier == %@ AND label BEGINSWITH %@", "inbox.row", question)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10), "\(question) is not in the Inbox")
            row.tap()
            let source = app.buttons["inbox.source"].firstMatch
            XCTAssertTrue(source.waitForExistence(timeout: 5), "\(question) has no source to open")
            source.tap()
            // Opened over the list: the tabs leave the screen.
            expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: menu)
            waitForExpectations(timeout: 10)
            sleep(1)
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(menu.waitForExistence(timeout: 5), "No list after going back from \(question)")
            shot("back-from-\(list)-\(question.prefix(5))")
            let tab = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != 'BackButton'", list)).firstMatch
            XCTAssertTrue(tab.isSelected, "\(question) did not go back to \(list)")
            app.terminate()
        }
    }

    /// The owner rewrites a Bot's instructions in Bot details (#4084): Edit opens them in place,
    /// Save shows what the server kept, and a refusal shows its reason under the field.
    func testOwnerEditsTheBotsInstructions() throws {
        openLeadDetails()
        XCTAssertEqual(instructionsShown(), "Ship the 2.4 release. Ask before tagging.", "Bot details does not show the Bot's instructions")
        app.buttons["bot-instructions-edit"].tap()
        let field = app.textViews["bot-instructions-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5), "Edit opens no field")
        XCTAssertFalse(app.buttons["bot-instructions-save"].isEnabled, "Save is offered with nothing changed")
        field.tap()
        field.typeText(" Thursday.")
        shot("6-bot-instructions-editing")
        // The server lists what it saved from now on, so the Bots poll does not bring the old text back.
        let saved = try String(contentsOf: live, encoding: .utf8)
            .replacingOccurrences(of: "Ship the 2.4 release. Ask before tagging.", with: "Ship 2.4 on Thursday.")
        try saved.write(to: live, atomically: true, encoding: .utf8)
        app.buttons["bot-instructions-save"].tap()
        XCTAssertTrue(app.textViews["bot-instructions-field"].waitForNonExistence(timeout: 5), "Save does not close the editor")
        XCTAssertEqual(instructionsShown(), "Ship 2.4 on Thursday.", "Bot details does not show what the server saved")
        shot("7-bot-instructions-saved")
    }

    /// Bot details shows the instructions as Markdown, as Desktop does (#4697): VoiceOver reads the
    /// words, not the characters that mark them up.
    func testTheInstructionsShowAsMarkdown() throws {
        let markdown = try String(contentsOf: live, encoding: .utf8).replacingOccurrences(
            of: "Ship the 2.4 release. Ask before tagging.",
            with: "**Ship** the 2.4 release.\\n\\n- Ask before tagging\\n- Post the [release notes](https:\\/\\/example.com\\/notes)")
        try markdown.write(to: live, atomically: true, encoding: .utf8)
        openLeadDetails()
        let shown = try XCTUnwrap(instructionsShown(), "Bot details does not show the Bot's instructions")
        XCTAssertFalse(shown.contains("**") || shown.contains("](") || shown.contains("- Ask"), "The instructions show their Markdown syntax: \(shown)")
        XCTAssertTrue(shown.contains("Ship the 2.4 release.") && shown.contains("Ask before tagging") && shown.contains("release notes"),
                      "The instructions lose their words: \(shown)")
        shot("9-bot-instructions-markdown")
    }

    /// #5597: the files a Bot sent start under their title in Bot details. Their list carries no
    /// links, so each image and video is a chip with its whole name, however long, and on an
    /// unfolded iPhone Duo two of them pushed every card in Bot details off the screen.
    func testBotsFilesStayInsideBotDetails() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        let file = { (id: String, name: String, type: String) -> [String: Any] in
            ["id": id, "fileName": name, "contentType": type, "status": "ready"]
        }
        let group: [String: Any] = [
            "groupId": "g-film", "createdAt": "2026-11-03T09:00:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
            "files": [file("f-film", "launch-film-director-preview-render-1080p-final.mp4", "video/mp4"),
                      file("f-icon", "feature-preview-large-icon-for-the-launch-post.png", "image/png")],
        ]
        responses["GET /agent-sessions/bot-lead/teams/\(Self.team)/file-transfers/downloads"] = ["status": 200, "body": ["groups": [group]]]
        // The Bot's own Task has answered, so its files are listed.
        responses["GET /agent/conversations/bot-lead"] = ["status": 200, "body": Self.row("bot-lead", "Release Lead", at: "09:00").merging([
            "messages": [Self.post("b1", from: ["type": "user", "id": "507f1f77bcf86cd799439011", "displayName": "You"], text: "Cut the launch film."),
                         ["id": "b2", "role": "assistant", "parts": [["type": "text", "text": "Here is the film and its icon."]]]],
            "messagesFirstIndex": 0, "messageCount": 2]) { $1 }]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        openLeadDetails()
        let list = app.scrollViews["agent-summary-list"]
        let title = list.staticTexts["Files"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "Bot details does not list the Bot's files")
        list.swipeUp()
        shot("16-bot-details-files")
        let window = app.windows.firstMatch.frame
        XCTAssertGreaterThanOrEqual(list.frame.minX, window.minX, "Bot details is wider than the screen: \(list.frame) in \(window)")
        XCTAssertLessThanOrEqual(list.frame.maxX, window.maxX, "Bot details is wider than the screen: \(list.frame) in \(window)")
        let film = list.buttons["Open launch-film-director-preview-render-1080p-final.mp4"]
        XCTAssertTrue(film.waitForExistence(timeout: 5), "The film is not listed under Files")
        XCTAssertEqual(film.frame.minX, title.frame.minX, accuracy: 1, "The files do not start under their title: \(film.frame), \(title.frame)")
    }

    /// What VoiceOver reads for the instructions: the text itself, or the text inside the Markdown view.
    private func instructionsShown() -> String? {
        let element = app.descendants(matching: .any)["bot-instructions-text"]
        guard element.waitForExistence(timeout: 5) else { return nil }
        if element.elementType == .staticText { return element.label }
        let text = element.staticTexts.firstMatch
        // The Markdown view ends its last paragraph with a line break; VoiceOver does not read it.
        return text.waitForExistence(timeout: 5) ? text.label.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    }

    func testARefusedSaveSaysWhyUnderTheField() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        responses["PATCH /agent/conversations/bot-lead/instructions"] = ["status": 400, "body": ["error": [
            "code": "invalid_request", "message": "Instructions must be at most 8000 characters"]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        openLeadDetails()
        XCTAssertTrue(app.buttons["bot-instructions-edit"].waitForExistence(timeout: 5))
        app.buttons["bot-instructions-edit"].tap()
        let field = app.textViews["bot-instructions-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(" More.")
        app.buttons["bot-instructions-save"].tap()
        let error = app.staticTexts["bot-instructions-error"]
        XCTAssertTrue(error.waitForExistence(timeout: 5), "A refused save says nothing")
        XCTAssertEqual(error.label, "Instructions must be at most 8000 characters")
        XCTAssertTrue(field.exists, "A refused save drops the edit")
        shot("8-bot-instructions-refused")
    }

    /// A teammate's Bot shows no instructions card, so nothing offers an edit the server would refuse.
    func testATeammatesBotShowsNoInstructions() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        for key in ["GET /agent/conversations", "GET /agent/conversations?bots=true"] {
            var page = try XCTUnwrap(responses[key] as? [String: Any])
            var body = try XCTUnwrap(page["body"] as? [String: Any])
            let rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
            body["conversations"] = rows.map { $0["sessionId"] as? String == "bot-lead" ? Self.teammates($0, canArchive: false) : $0 }
            page["body"] = body
            responses[key] = page
        }
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        openLeadDetails()
        XCTAssertTrue(app.descendants(matching: .any)["agent-summary-list"].waitForExistence(timeout: 10), "Bot details did not open")
        XCTAssertFalse(app.staticTexts["bot-instructions-text"].exists, "A teammate's Bot shows its instructions")
        XCTAssertFalse(app.buttons["bot-instructions-edit"].exists, "A teammate's Bot offers to edit its instructions")
    }

    private func openLeadDetails() {
        launch(page: "chats")
        let lead = app.staticTexts["Release Lead"].firstMatch
        XCTAssertTrue(lead.waitForExistence(timeout: 10), "Bots did not load")
        lead.tap()
        let name = app.buttons["bot-details-entry"]
        XCTAssertTrue(name.waitForExistence(timeout: 10), "The Bot's name opens nothing")
        name.tap()
    }

    /// Starts from no stored folds, so earlier runs leave nothing behind.
    private func launch(page: String) {
        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", page, "-nuphos.agent.foldedThreads", "{}"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
    }

    private static func row(
        _ id: String, _ title: String, at time: String, parent: String? = nil, avatar: String? = nil,
        question: String? = nil, working: Bool = false
    ) -> [String: Any] {
        var row: [String: Any] = [
            "sessionId": id, "teamId": team, "title": title, "firstMessage": title, "messageCount": 4,
            "createdAt": "2026-11-03T08:00:00Z", "lastActiveAt": "2026-11-03T\(time):00Z",
            "isOwner": true, "readOnly": false, "agentRuntime": "claude-code",
            "runtimeId": "11111111-1111-4111-8111-111111111111", "runtimeLabel": "Preview Codex",
            "runtimeState": ["schemaVersion": 2, "epoch": "test", "revision": 1, "state": working ? "active" : "idle",
                             "phase": working ? "running" : "idle",
                             "actions": ["send": true, "cancel": working, "reply": false, "steer": working]],
            "activitySeq": 2, "readSeq": 2,
        ]
        if let parent { row["parentSessionId"] = parent }
        if let avatar { row["avatar"] = avatar }
        if let question {
            row["inputRequests"] = [["id": "q-\(id)", "question": question, "options": ["Yes", "No"], "askedAt": "2026-11-03T\(time):00Z"]]
        }
        return row
    }

    private static func post(_ id: String, from sender: [String: Any], text: String) -> [String: Any] {
        ["id": id, "role": "user", "parts": [["type": "text", "text": text]],
         "metadata": ["version": 1, "sender": sender, "sentAt": "2026-11-03T09:50:00.000Z"],
         "createdAt": "2026-11-03T09:50:00.000Z"]
    }

    private static func teammates(_ row: [String: Any], canArchive: Bool) -> [String: Any] {
        row.merging(["isOwner": false, "canManage": false, "canArchive": canArchive, "watching": false]) { $1 }
    }

    private static func face(_ id: String, _ name: String, _ avatar: String) -> [String: Any] {
        ["id": id, "name": name, "agent": ["avatar": avatar, "provider": "claude-code"]]
    }

    // Under the 128 characters an XCUITest query takes.
    private static let longPost = "Moved the staging rollout to Thursday so the migration can finish first, and the on-call team will watch the error rate."

    private static func chat(
        _ id: String, _ title: String, at time: String, faces: [[String: Any]], group: Bool = false, agents: [String]? = nil,
        message: String = "On it."
    ) -> [String: Any] {
        var chat: [String: Any] = [
            "sessionId": id, "teamId": team, "kind": "channel", "title": title, "firstMessage": "", "messageCount": 3,
            "createdAt": "2026-11-02T08:00:00Z", "lastActiveAt": "2026-11-03T\(time):00Z",
            "isOwner": true, "readOnly": false, "activitySeq": 3, "readSeq": 3, "faces": faces,
            "agentSessionIds": agents ?? faces.compactMap { $0["agent"] == nil ? nil : $0["id"] as? String },
            "lastMessage": ["text": message, "from": (faces.last?["name"] as? String) ?? ""],
        ]
        if group { chat["group"] = true }
        return chat
    }

    private static func page(_ rows: [[String: Any]]) -> [String: Any] {
        ["status": 200, "body": ["conversations": rows, "parents": [], "nextCursor": NSNull(), "hasMore": false]]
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
