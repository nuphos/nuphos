import XCTest

/// Offline UI coverage; the real-backend runtime/model flow is verified separately.
final class BotDetailsRuntimeUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    private func launch(owner: Bool, textSize: String? = nil, language: String? = nil, requests: URL? = nil,
                        fixtureFile: URL? = nil, previewPhoto: Bool = false, botRead adjust: (inout [String: Any]) -> Void = { _ in },
                        responses extra: (inout [String: Any]) throws -> Void = { _ in }) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var channel = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
        var channelBody = try XCTUnwrap(channel["body"] as? [String: Any])
        channelBody["botId"] = "bot-plain"
        channel["body"] = channelBody
        responses["GET /agent/conversations/chat-bot-plain"] = channel
        let listing = try XCTUnwrap(responses["GET /agent/conversations"] as? [String: Any])
        let listingBody = try XCTUnwrap(listing["body"] as? [String: Any])
        let rows = try XCTUnwrap(listingBody["conversations"] as? [[String: Any]])
        var bot = rows[1]
        var listed = rows
        if !owner {
            listed[1]["isOwner"] = false
            listed[1]["canManage"] = false
            listed[1]["readOnly"] = true
        }
        var listingResponse = listing
        var listingBodyOut = listingBody
        listingBodyOut["conversations"] = listed
        listingResponse["body"] = listingBodyOut
        responses["GET /agent/conversations"] = listingResponse
        bot["messages"] = channelBody["messages"]
        bot["messagesFirstIndex"] = 0
        bot["isOwner"] = owner
        bot["canManage"] = owner
        bot["readOnly"] = !owner
        var botRead: [String: Any] = ["status": 200, "body": bot]
        adjust(&botRead)
        responses["GET /agent/conversations/bot-plain"] = botRead
        responses["GET /agent/conversations/chat-bot-plain/agents"] = ["status": 200, "body": ["agents": [[
            "sessionId": "bot-plain", "title": "Release notes",
            "ownerId": owner ? "507f1f77bcf86cd799439011" : "someone-else",
        ]]]]
        responses["GET /agent/conversations/bot-plain/model-config"] = ["status": 200, "body": [
            "status": "ready",
            "options": [["id": "model", "name": "Model", "kind": "model", "currentValue": "sonnet",
                         "options": [["value": "sonnet", "name": "Sonnet"], ["value": "opus", "name": "Opus"]]]],
        ]]
        // Only an owner's page asks for schedules; a non-owner without the route proves it never does.
        if owner { responses["GET /agent/triggers"] = ["status": 200, "body": [] as [Any]] }
        try extra(&responses)
        let live = fixtureFile ?? URL.temporaryDirectory.appending(path: "bot-details-runtime-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        if fixtureFile == nil { addTeardownBlock { try? FileManager.default.removeItem(at: live) } }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
            + (textSize.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
            + (language.map { ["-AppleLanguages", "(\($0))"] } ?? [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        if let requests { app.launchEnvironment["NUPHOS_PREVIEW_REQUESTS"] = requests.path }
        if previewPhoto { app.launchEnvironment["NUPHOS_PREVIEW_PHOTO"] = "1" }
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15)); row.tap()
        return app
    }

    /// The Bot's runtime and model are picked in its details, not its chat's composer.
    private func openDetails(_ app: XCUIApplication) {
        let entry = app.buttons["bot-details-entry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 15)); entry.tap()
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-runtime"].waitForExistence(timeout: 15))
    }

    /// Edit Bot changes name, background and instructions, and saves only those.
    func testOwnerEditsTheBot() throws {
        let sent = URL.temporaryDirectory.appending(path: "edit-bot-\(UUID()).jsonl")
        addTeardownBlock { try? FileManager.default.removeItem(at: sent) }
        let app = try launch(owner: true, requests: sent, responses: { responses in
            responses["PATCH /agent/conversations/bot-plain/title"] = ["status": 200, "body": [:]]
            responses["PATCH /agent/conversations/bot-plain/avatar"] = ["status": 200, "body": [:]]
            responses["PATCH /agent/conversations/bot-plain/instructions"] = ["status": 200, "body": ["instructions": "Be brief."]]
        })
        openDetails(app)
        shot("bot-details-ios-owner-edit-entry")
        app.buttons["bot-edit-entry"].tap()
        let name = app.textFields["edit-bot-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        shot("edit-bot-ios")
        name.tap()
        name.typeText(" v2")
        app.buttons["sky"].tap()
        let text = app.textViews["edit-bot-instructions"]
        text.tap()
        text.typeText("Be brief.")
        shot("edit-bot-ios-edited")
        app.buttons["Save"].tap()
        XCTAssertFalse(name.waitForExistence(timeout: 5), "The sheet stayed open after saving")
        let log = try String(contentsOf: sent, encoding: .utf8).replacingOccurrences(of: "\\/", with: "/")
        XCTAssertTrue(log.contains("PATCH /agent/conversations/bot-plain/title") && log.contains("Release notes v2"), log)
        XCTAssertTrue(log.contains("PATCH /agent/conversations/bot-plain/avatar") && log.contains("\"background\":\"sky\"") && log.contains("02-leonardo"), log)
        XCTAssertTrue(log.contains("PATCH /agent/conversations/bot-plain/instructions") && log.contains("Be brief."), log)
    }

    /// A picked photo uploads at once and becomes the Bot's face. `NUPHOS_PREVIEW_PHOTO` stands in for
    /// the system photo library.
    func testOwnerPicksABotPhoto() throws {
        let path = "/avatars/507f1f77bcf86cd799439011/" + String(repeating: "a", count: 64) + ".webp"
        // The square the app crops out of its drawn picture, as the backend would serve it.
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let hosted = UIGraphicsImageRenderer(size: CGSize(width: 384, height: 384), format: format).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 384, height: 384))
            UIColor.systemYellow.setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 112, y: 70, width: 160, height: 160))
            UIColor.systemGreen.setFill()
            context.fill(CGRect(x: 0, y: 260, width: 384, height: 124))
        }
        let app = try launch(owner: true, previewPhoto: true, responses: { responses in
            responses["PUT /agent/conversations/bot-plain/avatar/image"] = [
                "status": 200, "body": ["avatar": "https://api.preview.invalid" + path], "delayMs": 8000,
            ]
            responses["GET \(path)"] = [
                "status": 200, "headers": ["Content-Type": "image/png"], "bodyBase64": hosted.base64EncodedString(),
            ]
        })
        openDetails(app)
        app.buttons["bot-edit-entry"].tap()
        let pick = app.buttons["edit-bot-photo"]
        XCTAssertTrue(pick.waitForExistence(timeout: 10))
        XCTAssertEqual(pick.label, "Choose photo")
        XCTAssertGreaterThanOrEqual(pick.frame.height, 44)
        shot("edit-bot-ios-no-photo")
        pick.tap()
        // A character picked now would be replaced by the photo, so none can be picked, nor the sheet saved.
        let characters = [app.buttons["02-leonardo"], app.buttons["03-mona-lisa"]]
        for character in characters { XCTAssertFalse(character.isEnabled) }
        XCTAssertFalse(app.buttons["Save"].isEnabled)
        shot("edit-bot-ios-uploading")
        let preview = app.descendants(matching: .any)["edit-bot-photo-preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 15), "The uploaded photo never showed")
        XCTAssertEqual(pick.label, "Change photo")
        XCTAssertGreaterThanOrEqual(pick.frame.height, 44)
        for character in characters { XCTAssertTrue(character.isEnabled) }
        shot("edit-bot-ios-photo-picked")
    }

    /// A failed upload gives the characters back.
    func testCharactersReturnAfterAFailedPhotoUpload() throws {
        let app = try launch(owner: true, previewPhoto: true, responses: { responses in
            responses["PUT /agent/conversations/bot-plain/avatar/image"] = [
                "status": 500, "body": ["error": "Upload refused"], "delayMs": 8000,
            ]
        })
        openDetails(app)
        app.buttons["bot-edit-entry"].tap()
        let pick = app.buttons["edit-bot-photo"]
        XCTAssertTrue(pick.waitForExistence(timeout: 10))
        pick.tap()
        let character = app.buttons["03-mona-lisa"]
        XCTAssertFalse(character.isEnabled)
        let alert = app.alerts["Could not update photo"]
        XCTAssertTrue(alert.waitForExistence(timeout: 15))
        alert.buttons["OK"].tap()
        XCTAssertTrue(character.isEnabled)
        character.tap()
        XCTAssertTrue(character.isSelected)
    }

    /// Nothing changed, nothing sent.
    func testSavingUntouchedSendsNothing() throws {
        let sent = URL.temporaryDirectory.appending(path: "edit-bot-\(UUID()).jsonl")
        addTeardownBlock { try? FileManager.default.removeItem(at: sent) }
        let app = try launch(owner: true, requests: sent)
        openDetails(app)
        app.buttons["bot-edit-entry"].tap()
        XCTAssertTrue(app.textFields["edit-bot-name"].waitForExistence(timeout: 10))
        app.buttons["Save"].tap()
        XCTAssertFalse(app.textFields["edit-bot-name"].waitForExistence(timeout: 3))
        let log = ((try? String(contentsOf: sent, encoding: .utf8)) ?? "").replacingOccurrences(of: "\\/", with: "/")
        XCTAssertFalse(log.contains("PATCH"), log)
    }

    /// The Bot changed elsewhere while the sheet was open: renaming it must not write the old
    /// instructions back (#8438).
    func testRenamingKeepsInstructionsChangedElsewhere() throws {
        let sent = URL.temporaryDirectory.appending(path: "edit-bot-\(UUID()).jsonl")
        let fixture = URL.temporaryDirectory.appending(path: "edit-bot-live-\(UUID()).json")
        addTeardownBlock {
            try? FileManager.default.removeItem(at: sent)
            try? FileManager.default.removeItem(at: fixture)
        }
        func setInstructions(_ text: String, in responses: inout [String: Any]) throws {
            var listing = try XCTUnwrap(responses["GET /agent/conversations"] as? [String: Any])
            var body = try XCTUnwrap(listing["body"] as? [String: Any])
            var rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
            rows[1]["instructions"] = text
            body["conversations"] = rows
            listing["body"] = body
            responses["GET /agent/conversations"] = listing
        }
        let app = try launch(owner: true, requests: sent, fixtureFile: fixture, responses: { responses in
            try setInstructions("Old text.", in: &responses)
            responses["PATCH /agent/conversations/bot-plain/title"] = ["status": 200, "body": [:]]
            responses["PATCH /agent/conversations/bot-plain/instructions"] = ["status": 200, "body": ["instructions": "Old text."]]
        })
        openDetails(app)
        app.buttons["bot-edit-entry"].tap()
        let name = app.textFields["edit-bot-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertEqual(app.textViews["edit-bot-instructions"].value as? String, "Old text.")
        var changed = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        try setInstructions("Newer text written elsewhere.", in: &changed)
        try JSONSerialization.data(withJSONObject: changed).write(to: fixture, options: .atomic)
        // Nothing on screen shows the next read of the Bots; the app makes one every few seconds.
        sleep(10)
        name.tap()
        name.typeText(" v2")
        app.buttons["Save"].tap()
        XCTAssertFalse(name.waitForExistence(timeout: 5), "The sheet stayed open after saving")
        let log = try String(contentsOf: sent, encoding: .utf8).replacingOccurrences(of: "\\/", with: "/")
        XCTAssertTrue(log.contains("PATCH /agent/conversations/bot-plain/title"), log)
        XCTAssertFalse(log.contains("PATCH /agent/conversations/bot-plain/instructions"), log)
    }

    private func quota(used: Int) -> (inout [String: Any]) -> Void {
        { responses in
            let team = "GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/agent-runtimes"
            responses["\(team)/quota"] = ["status": 200, "body": ["quotas": [[
                "runtimeId": "11111111-1111-4111-8111-111111111111", "provider": "claude-code",
                "fetchedAt": ISO8601DateFormatter().string(from: Date()), "available": true,
                "windows": [["id": "five_hour", "label": "5-hour", "usedPercent": used,
                             "resetsAt": ISO8601DateFormatter().string(from: Date().addingTimeInterval(3 * 3600))]],
            ]]]]
        }
    }

    /// One usage bar reads the same as the picker's: amber from 80% used, red from 95%, spent at 100%.
    func testUsageBarShowsAmberRedAndSpentStates() throws {
        for (used, text, name) in [(85, "15% left", "amber"), (96, "4% left", "red"), (100, "Limit reached", "spent")] {
            let app = try launch(owner: true, responses: quota(used: used))
            openDetails(app)
            let usage = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
            XCTAssertTrue(usage.waitForExistence(timeout: 10), "No \(name) usage bar")
            shot("bot-details-ios-usage-\(name)")
            app.terminate()
        }
    }

    /// #8195: Antigravity's bar says whose limit it is: the Bot's model's, whatever the other family
    /// has left (#9378), and the one that ran out while the model is not known.
    func testAntigravityUsageNamesTheModelFamily() throws {
        let resetsAt = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3 * 3600))
        for (model, family, text) in [("gemini-3-flash", "Gemini", "85% left"), ("claude-sonnet-4-6", "Claude & GPT", "Limit reached · resets in "),
                                       ("", "Claude & GPT", "Limit reached · resets in ")] {
            let app = try launch(owner: true, responses: { responses in
                responses["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/agent-runtimes/quota"] = ["status": 200, "body": ["quotas": [[
                    "runtimeId": "11111111-1111-4111-8111-111111111111", "provider": "antigravity", "available": true,
                    "windows": [["id": "gemini-5h", "label": "Gemini · 5-hour", "usedPercent": 15, "resetsAt": resetsAt],
                                ["id": "3p-5h", "label": "Claude & GPT · 5-hour", "usedPercent": 100, "resetsAt": resetsAt]],
                ]]]]
                responses["GET /agent/conversations/bot-plain/model-config"] = ["status": 200, "body": [
                    "status": "ready",
                    "options": [["id": "model", "name": "Model", "kind": "model", "currentValue": model,
                                 "options": [["value": model, "name": model]]]],
                ]]
            })
            openDetails(app)
            let usage = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "\(family) · ", text)).firstMatch
            XCTAssertTrue(usage.waitForExistence(timeout: 10), "The Bot on \"\(model)\" does not show \(family) · \(text)")
            XCTAssertFalse(usage.label.contains("\u{A0}") || usage.label.contains("\u{2060}"), "VoiceOver reads what only shapes the line")
            shot("bot-details-ios-usage-antigravity-\(model.isEmpty ? "unknown" : model)")
            app.terminate()
        }
    }

    /// Task and Desktop sit side by side, and wrap rather than clip at a large text size.
    func testTaskAndDesktopFitAtLargeText() throws {
        for (size, name) in [("UICTContentSizeCategoryL", "default"), ("UICTContentSizeCategoryAccessibilityXL", "large-text")] {
            let app = try launch(owner: true, textSize: size, responses: { responses in
                var listing = responses["GET /agent/conversations"] as! [String: Any]
                var body = listing["body"] as! [String: Any]
                var rows = body["conversations"] as! [[String: Any]]
                rows[1]["runtimeState"] = ["schemaVersion": 2, "epoch": "test", "revision": 1, "state": "idle", "phase": "idle",
                                           "actions": ["send": true], "canOpenDesktop": true]
                body["conversations"] = rows
                listing["body"] = body
                responses["GET /agent/conversations"] = listing
            })
            openDetails(app)
            let task = app.buttons["bot-task-entry"], desktop = app.buttons["bot-desktop-entry"]
            XCTAssertTrue(desktop.waitForExistence(timeout: 10), "No Desktop button at \(name) text")
            XCTAssertTrue(task.waitForExistence(timeout: 10), "No Task button beside Desktop at \(name) text")
            let screen = app.windows.firstMatch.frame
            for button in [task, desktop] {
                XCTAssertGreaterThanOrEqual(button.frame.minX, screen.minX, "Clipped at \(name) text")
                XCTAssertLessThanOrEqual(button.frame.maxX, screen.maxX, "Clipped at \(name) text")
            }
            shot("bot-details-ios-task-desktop-\(name)")
            app.terminate()
        }
    }

    /// The owner sees usage and access, then picks the Bot's model.
    func testOwnerSeesDesktopUsageAndAccessAndPicksModel() throws {
        let app = try launch(owner: true, responses: quota(used: 38))
        XCTAssertTrue(app.buttons["bot-details-entry"].waitForExistence(timeout: 15))
        shot("bot-details-ios-chat")
        openDetails(app)
        XCTAssertTrue(app.buttons["bot-task-entry"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["bot-desktop-entry"].exists, "A Bot without a desktop shows the desktop button")
        let usage = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '62% left'")).firstMatch
        XCTAssertTrue(usage.waitForExistence(timeout: 10), "No runtime usage bar")
        let credentials = app.descendants(matching: .any)["bot-details-access-credentials"]
        XCTAssertTrue(credentials.waitForExistence(timeout: 10), "No Access section")
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-access-computers"].exists)
        XCTAssertTrue(app.buttons["bot-details-mode"].exists, "The owner cannot see the permission mode")
        assertModeRowIsNamedByMode(app)
        XCTAssertLessThan(app.descendants(matching: .any)["bot-details-runtime"].frame.minY, credentials.frame.minY)
        assertDesktopSections(app)
        shot("bot-details-ios-owner-aligned")
        let runtime = app.buttons["bot-details-runtime"]
        let model = app.buttons["bot-details-model"]
        XCTAssertTrue(runtime.exists)
        XCTAssertTrue(model.waitForExistence(timeout: 10))
        XCTAssertLessThan(runtime.frame.minY, model.frame.minY)
        shot("bot-details-ios-owner")
        model.tap()
        XCTAssertTrue(app.buttons["Opus"].waitForExistence(timeout: 10), "The Bot's model choices did not load")
        XCTAssertTrue(app.buttons["Opus"].isEnabled)
        shot("bot-details-ios-model")
    }

    /// The mode name is translated, as on Desktop.
    func testPermissionRowIsLocalized() throws {
        let app = try launch(owner: true, language: "zh-Hant", responses: quota(used: 38))
        openDetails(app)
        XCTAssertTrue(app.staticTexts["自動模式"].waitForExistence(timeout: 15), "The permission mode is not localized")
        XCTAssertFalse(app.staticTexts["Auto Mode"].exists)
        shot("bot-details-ios-owner-zh-hant")
    }

    /// Desktop labels the row with the mode itself, not with "Permission mode".
    private func assertModeRowIsNamedByMode(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["Auto Mode"].exists, "The permission row is not named by its mode")
        XCTAssertFalse(app.staticTexts["Permission mode"].exists, "The permission row still says Permission mode")
    }

    /// Desktop's Bot details has no Instructions, and always has "Needs your input".
    private func assertDesktopSections(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["Needs your input"].waitForExistence(timeout: 10), "No Needs your input section")
        XCTAssertFalse(app.staticTexts["Bot instructions"].exists, "Desktop's Bot details has no Instructions")
    }

    /// What the Bot is waiting on and running shows in its details, as on Desktop.
    func testBotDetailsShowsWorkSections() throws {
        let app = try launch(owner: true, responses: { responses in
            let summary = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .appending(path: "tests/fixtures/agent-summary-responses.json")
            let dock = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: summary)) as? [String: Any])
            let dockRows = try XCTUnwrap(((dock["GET /agent/conversations"] as? [String: Any])?["body"] as? [String: Any])?["conversations"] as? [[String: Any]])
            let waiting = try XCTUnwrap(dockRows.first)
            var listing = try XCTUnwrap(responses["GET /agent/conversations"] as? [String: Any])
            var body = try XCTUnwrap(listing["body"] as? [String: Any])
            var rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
            let i = try XCTUnwrap(rows.firstIndex { $0["sessionId"] as? String == "bot-plain" })
            rows[i]["runtimeState"] = waiting["runtimeState"]
            rows[i]["inputRequests"] = waiting["inputRequests"]
            var child = rows[i]
            child["sessionId"] = "task-child"; child["title"] = "Check the release build"
            child["firstMessage"] = "Check the release build"; child["parentSessionId"] = "bot-plain"
            child["runtimeState"] = nil; child["inputRequests"] = nil
            rows.append(child)
            body["conversations"] = rows
            listing["body"] = body
            responses["GET /agent/conversations"] = listing
            var pending = try XCTUnwrap(dock["GET /agent/conversations?pendingDecision=true"] as? [String: Any])
            var pendingBody = try XCTUnwrap(pending["body"] as? [String: Any])
            var pendingRow = rows[i]
            pendingRow["inputRequests"] = waiting["inputRequests"]
            pendingBody["conversations"] = [pendingRow]
            pending["body"] = pendingBody
            responses["GET /agent/conversations?pendingDecision=true"] = pending
            // Files are listed for a session the agent has answered in.
            var read = try XCTUnwrap(responses["GET /agent/conversations/bot-plain"] as? [String: Any])
            var readBody = try XCTUnwrap(read["body"] as? [String: Any])
            var messages = try XCTUnwrap(readBody["messages"] as? [[String: Any]])
            messages[messages.count - 1]["role"] = "assistant"
            readBody["messages"] = messages
            read["body"] = readBody
            responses["GET /agent/conversations/bot-plain"] = read
            responses["GET /agent-sessions/bot-plain/teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/downloads"] =
                dock["GET /agent-sessions/dock-a/teams/64b5f1c2e4b0a1d2c3e4f5a6/file-transfers/downloads"]
        })
        openDetails(app)
        let list = app.scrollViews.firstMatch
        for title in ["Ship the release after checks pass?", "Background tasks", "Sub-tasks", "Files"] {
            for _ in 0..<5 where !app.staticTexts[title].firstMatch.exists { list.swipeUp() }
            XCTAssertTrue(app.staticTexts[title].firstMatch.waitForExistence(timeout: 5), "Bot details has no \(title)")
        }
        shot("bot-details-ios-work-sections")
    }

    /// The Desktop button sits beside Task in the details of a Bot whose runtime has a desktop.
    func testOwnerOpensDesktopFromBotDetails() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let row = app.staticTexts["Sign-in helper"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15)); row.tap()
        openDetails(app)
        let desktop = app.buttons["bot-desktop-entry"]
        XCTAssertTrue(desktop.waitForExistence(timeout: 10), "The owner has no Desktop button")
        shot("bot-details-ios-owner-desktop")
        desktop.tap()
        XCTAssertTrue(app.buttons["Close desktop"].waitForExistence(timeout: 10), "The desktop viewer did not open")
    }

    /// Only the owner can edit the Bot, as on Desktop's Edit Bot.
    func testMemberSeesEverythingReadOnlyAndNoTriggers() throws {
        let app = try launch(owner: false)
        openDetails(app)
        XCTAssertFalse(app.buttons["bot-edit-entry"].exists, "A member can edit the Bot")
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-access-credentials"].waitForExistence(timeout: 10), "No Access section")
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-access-computers"].exists)
        XCTAssertFalse(app.buttons["bot-details-access-credentials"].exists, "Access should be read-only")
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-mode"].exists, "No permission mode row for a Bot you can't manage")
        XCTAssertFalse(app.buttons["bot-details-mode"].exists, "The permission mode should be read-only")
        assertModeRowIsNamedByMode(app)
        XCTAssertTrue(app.images["Read-only"].firstMatch.exists, "A read-only row has no lock")
        XCTAssertFalse(app.buttons["bot-desktop-entry"].exists)
        assertDesktopSections(app)
        XCTAssertFalse(app.staticTexts["Triggers"].exists, "Triggers are for people who manage the Bot")
        XCTAssertFalse(app.buttons["Couldn't load schedules. Retry"].waitForExistence(timeout: 4), "Schedules load for a card that is hidden")
        shot("bot-details-ios-member-aligned")
        XCTAssertFalse(app.buttons["bot-details-runtime"].exists, "Only the owner can move the Bot")
        let model = app.descendants(matching: .any)["bot-details-model"].firstMatch
        XCTAssertTrue(model.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Sonnet"].waitForExistence(timeout: 10), "The Bot's model is missing")
        shot("bot-details-ios-member")
        XCTAssertFalse(app.buttons["bot-details-model"].exists, "The model row of a Bot you can't manage looks tappable")
        model.tap()
        XCTAssertFalse(app.buttons["Opus"].waitForExistence(timeout: 2), "The model row of a Bot you can't manage should not open")
        shot("bot-details-ios-member-model")
    }

    /// A Bot whose own read is slow still shows what it runs and its model while that read is on its way.
    func testRuntimeShowsWhileBotLoads() throws {
        let app = try launch(owner: true, botRead: { $0["delayMs"] = 15000 })
        openDetails(app)
        let labels = app.descendants(matching: .any).matching(identifier: "bot-details-runtime")
            .allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertFalse(labels.contains("Choose runtime"), "The runtime read as unset: \(labels)")
        XCTAssertTrue(labels.contains("Preview Box"), "The Bot's runtime is missing: \(labels)")
        XCTAssertTrue(app.staticTexts["Sonnet"].waitForExistence(timeout: 6), "The Bot's model did not show while it loads")
        XCTAssertFalse(app.buttons["bot-details-runtime"].exists, "The Bot's read landed before the check")
        shot("bot-details-ios-loading")
        XCTAssertFalse(app.images["Read-only"].exists, "A loading Bot showed read-only locks in Access")
        XCTAssertTrue(app.descendants(matching: .any)["bot-details-access-loading"].exists, "A loading Bot did not show a loading indicator in Access")
        XCTAssertTrue(app.buttons["bot-details-runtime"].waitForExistence(timeout: 30), "The owner cannot move the Bot once it has loaded")
        XCTAssertTrue(app.buttons["bot-details-access-credentials"].waitForExistence(timeout: 10), "Owner Credentials stayed read-only after load")
        XCTAssertTrue(app.buttons["bot-details-access-computers"].exists, "Owner Computers stayed read-only after load")
        XCTAssertTrue(app.buttons["bot-details-mode"].exists, "Owner permission mode stayed read-only after load")
        XCTAssertFalse(app.images["Read-only"].exists, "Owner Access still showed read-only locks after load")
        shot("bot-details-ios-loaded")
    }

    /// A Bot whose own read fails still shows what it runs and its model, never fakes read-only
    /// access locks, and recovers editable owner controls once Retry succeeds.
    func testRuntimeAndModelShowWhenBotReadFails() throws {
        let live = URL.temporaryDirectory.appending(path: "bot-details-runtime-\(UUID()).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        var recoveredRead: [String: Any] = [:]
        let app = try launch(owner: true, fixtureFile: live, botRead: {
            recoveredRead = $0
            if var body = recoveredRead["body"] as? [String: Any] {
                body["credentialAccess"] = ["allCredentials": true, "allDevices": true]
                recoveredRead["body"] = body
            }
            $0 = ["status": 500, "body": ["error": "internal"]]
        })
        openDetails(app)
        shot("bot-details-ios-failed")
        let labels = app.descendants(matching: .any).matching(identifier: "bot-details-runtime")
            .allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertTrue(labels.contains("Preview Box"), "The Bot's runtime is missing: \(labels)")
        XCTAssertTrue(app.staticTexts["Sonnet"].waitForExistence(timeout: 15), "The Bot's model never showed")
        XCTAssertFalse(app.images["Read-only"].exists, "A failed Bot load showed read-only locks in Access")
        let retry = app.buttons["bot-details-access-retry"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10), "A failed Bot load offered no Retry button in Access")
        shot("bot-details-ios-failed-model")

        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        responses["GET /agent/conversations/bot-plain"] = recoveredRead
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        retry.tap()
        XCTAssertTrue(app.buttons["bot-details-access-credentials"].waitForExistence(timeout: 10), "Owner Credentials did not recover after Retry")
        XCTAssertTrue(app.buttons["bot-details-access-computers"].exists, "Owner Computers did not recover after Retry")
        XCTAssertTrue(app.buttons["bot-details-mode"].exists, "Owner permission mode did not recover after Retry")
        XCTAssertTrue(app.buttons["bot-details-runtime"].exists, "Owner Runtime stayed read-only after Retry")
        XCTAssertFalse(app.images["Read-only"].exists, "Owner Access still showed read-only locks after Retry")
        shot("bot-details-ios-recovered")
    }

    /// A viewer who cannot read a Bot's session (404 "Conversation not found") sees no Access card
    /// and no dead-end Retry button, while Runtime and Model still show.
    func testMemberWithUnsharedBotHidesAccessInsteadOfRetry() throws {
        let app = try launch(owner: false, botRead: {
            $0 = ["status": 404, "body": ["error": ["message": "Conversation not found"]]]
        })
        openDetails(app)
        let labels = app.descendants(matching: .any).matching(identifier: "bot-details-runtime")
            .allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertTrue(labels.contains("Preview Box"), "The Bot's runtime is missing: \(labels)")
        XCTAssertTrue(app.staticTexts["Sonnet"].waitForExistence(timeout: 15), "The Bot's model never showed")
        XCTAssertFalse(app.staticTexts["Access"].exists, "Access card should be hidden when the Bot session is not readable")
        XCTAssertFalse(app.buttons["bot-details-access-retry"].exists, "Unreadable Bot session offered a dead-end Retry")
        XCTAssertFalse(app.staticTexts["Conversation not found"].exists, "Unreadable Bot session showed a 404 error")
        XCTAssertFalse(app.images["Read-only"].exists, "Unreadable Bot session showed read-only locks")
        XCTAssertFalse(app.staticTexts["Triggers"].exists, "Unreadable Bot session showed Triggers")
        shot("bot-details-ios-member-404")
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
