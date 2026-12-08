import XCTest

final class BotPinsUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    func testPinnedRowLeavesTheListAndUnpinBringsItBack() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        var channels = try XCTUnwrap(responses["GET /agent/conversations?kind=channel"] as? [String: Any])
        var body = try XCTUnwrap(channels["body"] as? [String: Any])
        var rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
        rows[0]["lastMessage"] = ["text": "The release checklist is ready. Please review the API changes before we ship."]
        body["conversations"] = rows
        channels["body"] = body
        responses["GET /agent/conversations?kind=channel"] = channels
        let favorites: [String: Any] = ["entries": [["label": "Release ops", "href": "/teams/\(team)/agent/chat-release"]], "revision": 1]
        responses["GET /teams/\(team)/favorites"] = ["status": 200, "body": favorites]
        responses["PUT /teams/\(team)/favorites"] = ["status": 200, "body": favorites]
        let live = URL.temporaryDirectory.appending(path: "bot-pins-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let shelf = app.scrollViews["PinnedBotsShelf"]
        XCTAssertTrue(shelf.waitForExistence(timeout: 15))
        let pin = shelf.buttons.firstMatch
        XCTAssertTrue(pin.exists)
        XCTAssertFalse(pin.label.isEmpty, "VoiceOver needs the pinned conversation title")
        // As on Desktop, the pinned chat sits only in the shelf, not in the list below it.
        let pinnedTitle = app.staticTexts.matching(identifier: "release-planning")
        XCTAssertTrue(app.staticTexts["design-review"].waitForExistence(timeout: 5))
        XCTAssertEqual(pinnedTitle.count, shelf.staticTexts.matching(identifier: "release-planning").count,
                       "A pinned chat must leave the Bots list")
        shot("pinned-row-leaves-list")
        pin.press(forDuration: 1)
        let unpin = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Unpin'")).firstMatch
        XCTAssertTrue(unpin.waitForExistence(timeout: 5))
        shot("bot-pin-preview")
        unpin.tap()
        // Later polls must observe the unpin, as a real server would.
        responses["GET /teams/\(team)/favorites"] = ["status": 200, "body": ["entries": [], "revision": 2]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        XCTAssertTrue(shelf.waitForNonExistence(timeout: 3))
        XCTAssertTrue(pinnedTitle.firstMatch.waitForExistence(timeout: 5), "Unpinning returns the chat to the list")
        shot("unpinned-row-returns")
        let row = app.staticTexts["design-review"].firstMatch
        XCTAssertTrue(row.exists)
        row.press(forDuration: 1)
        // This fixture row is an ordinary channel, with no botId.
        XCTAssertNil(rows[1]["botId"])
        let pinAction = app.buttons["Pin"].firstMatch
        XCTAssertTrue(pinAction.waitForExistence(timeout: 5))
        shot("bot-row-preview")
        pinAction.tap()
        XCTAssertTrue(shelf.waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts.matching(identifier: "design-review").count,
                       shelf.staticTexts.matching(identifier: "design-review").count, "Pinning a chat takes it out of the list")
    }
    func testLongPressingSecondPinUsesItsOwnConversation() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        let favorites: [String: Any] = ["entries": [
            ["label": "Release", "href": "/teams/\(team)/agent/chat-release"],
            ["label": "Design", "href": "/teams/\(team)/agent/chat-design"],
        ], "revision": 1]
        responses["GET /teams/\(team)/favorites"] = ["status": 200, "body": favorites]
        responses["PUT /teams/\(team)/favorites"] = ["status": 200, "body": favorites]
        let live = URL.temporaryDirectory.appending(path: "bot-pins-two-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let first = app.buttons["PinnedBot-chat-release"]
        let second = app.buttons["PinnedBot-chat-design"]
        XCTAssertTrue(second.waitForExistence(timeout: 15))
        first.press(forDuration: 1)
        XCTAssertTrue(app.buttons["Unpin"].waitForExistence(timeout: 5))
        shot("first-pin-menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.75)).tap()
        XCTAssertTrue(app.buttons["Unpin"].waitForNonExistence(timeout: 5))
        second.press(forDuration: 1)
        XCTAssertTrue(app.buttons["Unpin"].waitForExistence(timeout: 5))
        shot("second-pin-menu")
        app.buttons["Unpin"].tap()
        XCTAssertTrue(second.waitForNonExistence(timeout: 5), "Unpin targeted the wrong Bot")
        XCTAssertTrue(first.exists, "Unpinning the second Bot removed the first")
    }


    /// A Bot's owner reaches its Task, runtime and model from the chat's header in one tap,
    /// as before Bot details (#3873 left them only behind the Bot's name).
    func testBotChatHeaderOpensTheBotsTaskWithRuntimeAndModel() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["botId"] = "bot-plain"
        detail["body"] = body
        responses["GET /agent/conversations/chat-bot-plain"] = detail
        let listing = responses["GET /agent/conversations"] as! [String: Any]
        var task = ((listing["body"] as! [String: Any])["conversations"] as! [[String: Any]])[1]
        task["messages"] = body["messages"]; task["messagesFirstIndex"] = 0; task["readOnly"] = false
        responses["GET /agent/conversations/bot-plain"] = ["status": 200, "body": task]
        responses["GET /agent/conversations/bot-plain/model-config"] = ["status": 200, "body": [
            "status": "ready",
            "options": [["id": "model", "name": "Model", "kind": "model", "currentValue": "sonnet",
                         "options": [["value": "sonnet", "name": "Sonnet"], ["value": "opus", "name": "Opus"]]]],
        ]]
        let live = URL.temporaryDirectory.appending(path: "bot-header-task-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10)); row.tap()
        let more = app.buttons["chat.more"]
        XCTAssertTrue(more.waitForExistence(timeout: 10), "The Bot chat's header has no More button")
        more.tap()
        let entry = app.buttons["Task"]
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "The Bot chat's More has no Task")
        shot("bot-header-task")
        entry.tap()
        XCTAssertTrue(app.buttons["agent-summary-button"].waitForExistence(timeout: 10), "The header's Task button did not open the Bot's Task")
        let input = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        input.tap()
        let runtime = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Switch runtime'")).firstMatch
        XCTAssertTrue(runtime.waitForExistence(timeout: 10), "The Bot's Task offers no runtime switch")
        XCTAssertTrue(app.buttons["Model settings"].waitForExistence(timeout: 10), "The Bot's Task shows no model")
        shot("bot-task-runtime-model")
        runtime.tap()
        XCTAssertTrue(app.navigationBars["Choose runtime"].waitForExistence(timeout: 10), "Switch runtime opened nothing")
        shot("bot-task-runtime-picker")
    }

    func testBotTaskReturnsToItsChat() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["botId"] = "bot-plain"
        detail["body"] = body
        responses["GET /agent/conversations/chat-bot-plain"] = detail
        let listing = responses["GET /agent/conversations"] as! [String: Any]
        let bot = ((listing["body"] as! [String: Any])["conversations"] as! [[String: Any]])[1]
        var task = bot
        task["messages"] = body["messages"]; task["messagesFirstIndex"] = 0; task["readOnly"] = false
        responses["GET /agent/conversations/bot-plain"] = ["status": 200, "body": task]
        let live = URL.temporaryDirectory.appending(path: "bot-task-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10)); row.tap()
        // The Bot's own Task opens from its details, under its name (#2983).
        let name = app.buttons["bot-details-entry"]
        XCTAssertTrue(name.waitForExistence(timeout: 10)); name.tap()
        let entry = app.buttons["bot-task-entry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 10)); shot("bot-chat-task-entry"); entry.tap()
        XCTAssertTrue(app.buttons["conversation-trigger-entry"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Task options"].waitForExistence(timeout: 10))
        app.buttons["Task options"].tap()
        shot("bot-task-options")
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "Work tools").firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "Share").firstMatch.exists)
        // A Bot's Task cannot be shared, but its link and ID still copy, as on Desktop. The test does not
        // read the clipboard back: from the runner process that raises iOS's paste prompt.
        for item in ["Copy link", "Copy Bot ID"] {
            let button = app.descendants(matching: .any).matching(identifier: item).firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 5), item)
            button.tap()
            XCTAssertTrue(app.buttons["Task options"].waitForExistence(timeout: 5))
            app.buttons["Task options"].tap()
        }
        app.descendants(matching: .any).matching(identifier: "Rename").firstMatch.tap()
        XCTAssertTrue(app.alerts["Rename task"].waitForExistence(timeout: 5))
        app.alerts["Rename task"].buttons["Cancel"].tap()
        app.buttons["agent-summary-button"].tap()
        XCTAssertTrue(app.buttons["Close summary"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Archive"].exists, "Bot summary must not bypass archive confirmation")
        shot("bot-own-task")
        app.buttons["Close summary"].tap()
        app.buttons["Task options"].tap()
        app.descendants(matching: .any).matching(identifier: "Archive").firstMatch.tap()
        XCTAssertTrue(app.alerts["This is a Bot. Archive the Bot?"].waitForExistence(timeout: 5))
        app.alerts.buttons["Cancel"].tap()
        app.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 5), "Back must return to the Bot chat, not its list")
        shot("bot-task-returned-to-chat")
        if app.windows.firstMatch.horizontalSizeClass == .regular {
            XCTAssertTrue(app.buttons["Account"].isHittable)
            XCTAssertTrue(app.buttons["Computers & runtimes"].isHittable)
            XCTAssertTrue(app.buttons["Create"].isHittable)
            app.buttons["Account"].tap()
            XCTAssertTrue(app.buttons["Close account"].waitForExistence(timeout: 5))
            app.buttons["Close account"].tap()
            name.tap()
            XCTAssertTrue(entry.waitForExistence(timeout: 5)); entry.tap()
            XCTAssertTrue(app.buttons["agent-summary-button"].waitForExistence(timeout: 5))
            app.staticTexts["Sign-in helper"].firstMatch.tap()
            let header = app.buttons["bot-details-entry"]
            let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "Sign-in helper"), object: header)
            XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 5), .completed)
            XCTAssertTrue(app.buttons["agent-summary-button"].waitForNonExistence(timeout: 5), "Selecting another chat must pop the previous Bot Task")
            shot("bot-task-selection-reset")
        }
    }

    /// As on Desktop (#4080): a pull request linked to the Bot's own session stays off Bot details.
    /// A Task's summary keeps it (AgentSummaryUITests).
    func testBotDetailsLeavesOutChanges() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["botId"] = "bot-plain"
        detail["body"] = body
        responses["GET /agent/conversations/chat-bot-plain"] = detail
        let listing = responses["GET /agent/conversations"] as! [String: Any]
        var task = ((listing["body"] as! [String: Any])["conversations"] as! [[String: Any]])[1]
        task["messages"] = body["messages"]; task["messagesFirstIndex"] = 0; task["readOnly"] = false
        responses["GET /agent/conversations/bot-plain"] = ["status": 200, "body": task]
        responses["GET /agent/conversations/bot-plain/resources"] = ["status": 200, "body": ["resources": [[
            "id": "pr1", "provider": "github", "title": "Release notes for 0.26",
            "url": "https://github.com/example/project/pull/42", "state": "open", "number": 42,
        ]]]]
        let live = URL.temporaryDirectory.appending(path: "bot-details-changes-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10)); row.tap()
        let name = app.buttons["bot-details-entry"]
        XCTAssertTrue(name.waitForExistence(timeout: 10)); name.tap()
        XCTAssertTrue(app.staticTexts["Bot details"].firstMatch.waitForExistence(timeout: 10))
        // Long enough for the Bot's linked pull request to load, so its absence is the panel's choice.
        XCTAssertFalse(app.staticTexts["Release notes for 0.26"].waitForExistence(timeout: 5))
        for _ in 0..<3 where app.scrollViews["agent-summary-list"].exists { app.scrollViews["agent-summary-list"].swipeUp() }
        XCTAssertFalse(app.staticTexts["Changes"].exists)
        XCTAssertFalse(app.staticTexts["Release notes for 0.26"].exists)
        shot("bot-details-no-changes")
    }

    /// On a phone, a Bot's runtime and model are in view without scrolling the composer's
    /// controls row, and Bot details names the model (#4204).
    func testBotRuntimeAndModelAreInViewOnAPhone() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var detail = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
        var body = try XCTUnwrap(detail["body"] as? [String: Any])
        body["botId"] = "bot-plain"
        detail["body"] = body
        responses["GET /agent/conversations/chat-bot-plain"] = detail
        let listing = responses["GET /agent/conversations"] as! [String: Any]
        var task = ((listing["body"] as! [String: Any])["conversations"] as! [[String: Any]])[1]
        task["messages"] = body["messages"]; task["messagesFirstIndex"] = 0; task["readOnly"] = false
        responses["GET /agent/conversations/bot-plain"] = ["status": 200, "body": task]
        responses["GET /agent/conversations/bot-plain/model-config"] = ["status": 200, "body": [
            "status": "ready",
            "options": [["id": "model", "name": "Model", "kind": "model", "currentValue": "sonnet",
                         "options": [["value": "sonnet", "name": "Sonnet"], ["value": "opus", "name": "Opus"]]]],
        ]]
        let live = URL.temporaryDirectory.appending(path: "bot-runtime-model-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10)); row.tap()
        let name = app.buttons["bot-details-entry"]
        XCTAssertTrue(name.waitForExistence(timeout: 10)); name.tap()
        let model = app.buttons.matching(NSPredicate(format: "identifier == 'bot-details-model' AND label CONTAINS 'Sonnet'")).firstMatch
        XCTAssertTrue(model.waitForExistence(timeout: 10), "Bot details does not name the Bot's model")
        shot("bot-details-model")
        let entry = app.buttons["bot-task-entry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 10)); entry.tap()
        XCTAssertTrue(app.buttons["agent-summary-button"].waitForExistence(timeout: 10))
        let input = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        input.tap()
        let runtime = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Switch runtime'")).firstMatch
        let modelChip = app.buttons["Model settings"]
        XCTAssertTrue(runtime.waitForExistence(timeout: 10))
        XCTAssertTrue(modelChip.waitForExistence(timeout: 10))
        let screen = app.windows.firstMatch.frame
        XCTAssertTrue(screen.contains(runtime.frame), "The runtime chip starts off-screen: \(runtime.frame)")
        XCTAssertTrue(screen.contains(modelChip.frame), "The model chip starts off-screen: \(modelChip.frame)")
        shot("bot-task-runtime-model-in-view")
    }

    /// An unread or waiting pin says its newest post in a bubble over its face,
    /// borrowing a free neighbour's tile. A Bot at work, or an unread pin with no
    /// newest post, shows nothing over its face, so it lends its tile too.
    func testUnreadPinsSayTheirNewestPost() throws {
        let long = "I checked all three pricing pages and the annual discount is wrong on two of them."
        let cases: [(String, [String: (state: String, text: String)])] = [
            ("pin-bubble-single", ["atlas": ("unread", "Prices updated on all three plans.")]),
            ("pin-bubble-long", ["atlas": ("unread", long)]),
            ("pin-bubble-edges", ["desk": ("unread", long), "herald": ("unread", "Found 3 competitor launches this week.")]),
            ("pin-bubble-waiting-running", ["desk": ("waiting", "Approve the v2.4 release notes?"), "scout": ("running", "Still checking the pricing pages.")]),
            ("pin-bubble-beside-running", ["desk": ("unread", "Ready to tag v2.4 when you are."), "atlas": ("running", "Still checking the pricing pages."),
                                           "scout": ("quiet", "")]),
            ("pin-bubble-attachment", ["herald": ("unread", "")]),
        ]
        for (name, states) in cases {
            let app = try launchPins(states)
            let shelf = app.scrollViews["PinnedBotsShelf"]
            XCTAssertTrue(shelf.waitForExistence(timeout: 15))
            for (_, state) in states where state.state != "running" && !state.text.isEmpty {
                XCTAssertTrue(app.staticTexts[state.text].firstMatch.waitForExistence(timeout: 5), "\(name): no bubble says the newest post")
            }
            for (id, state) in states where state.state == "running" {
                XCTAssertEqual(app.buttons["PinnedBot-\(id)"].value as? String, "Running", "A Bot at work still says so to VoiceOver")
                XCTAssertFalse(app.staticTexts[state.text].exists, "A Bot at work says nothing over its face")
            }
            for (id, state) in states where state.state == "quiet" {
                XCTAssertEqual(app.buttons["PinnedBot-\(id)"].value as? String, "Unread posts", "A quiet pin still says so to VoiceOver")
            }
            if name == "pin-bubble-attachment" {
                XCTAssertTrue(app.staticTexts["Attachment"].firstMatch.waitForExistence(timeout: 5), "A free neighbour leaves room to name the attachment")
            }
            shot(name)
            app.terminate()
        }
    }

    /// A pin whose newest post is the viewer's own never says it back to them,
    /// whether the Bot waits on them or the chat is unread (#5788).
    func testAPinNeverBubblesTheViewersOwnPost() throws {
        let asked = "Use the Tokyo region for the staging deploy."
        let unread = "Ship the v2.4 notes after lunch."
        let app = try launchPins(["desk": ("mine", asked), "atlas": ("mine-unread", unread)])
        XCTAssertTrue(app.scrollViews["PinnedBotsShelf"].waitForExistence(timeout: 15))
        XCTAssertEqual(app.buttons["PinnedBot-desk"].value as? String, "Needs your input")
        XCTAssertEqual(app.buttons["PinnedBot-atlas"].value as? String, "Unread posts")
        shot("pin-own-post")
        XCTAssertFalse(app.staticTexts[asked].exists, "A waiting pin says the viewer's own post")
        XCTAssertFalse(app.staticTexts[unread].exists, "An unread pin says the viewer's own post")
    }

    /// With nothing to say, a pin still marks its face, as Desktop's `PinMark`:
    /// one ink dot, labelled for a question or an unread reply, never the attention red.
    func testAPinWithNothingToSayMarksItsFace() throws {
        let app = try launchPins(["desk": ("mine", "Use the Tokyo region for the staging deploy."),
                                  "atlas": ("mine-unread", "Ship the v2.4 notes after lunch.")])
        XCTAssertTrue(app.scrollViews["PinnedBotsShelf"].waitForExistence(timeout: 15))
        let desk = app.descendants(matching: .any)["PinMark-desk"]
        XCTAssertTrue(desk.waitForExistence(timeout: 5), "A pin waiting on the viewer shows no mark")
        XCTAssertEqual(desk.label, "Needs your input")
        XCTAssertEqual(app.descendants(matching: .any)["PinMark-atlas"].label, "Unread reply")
    }

    /// A neighbour's bubble never borrows a marked face's column, so the dot stays in view,
    /// as Desktop's `bubbleSpan` keeps a marked column.
    func testANeighbourBubbleLeavesTheMarkInView() throws {
        let desk = "Ready to tag v2.4 when CI is green.", scout = "Found 3 competitor launches this week."
        let app = try launchPins(["desk": ("unread", desk), "atlas": ("mine-unread", "Ship the v2.4 notes after lunch."),
                                  "scout": ("unread", scout)])
        XCTAssertTrue(app.scrollViews["PinnedBotsShelf"].waitForExistence(timeout: 15))
        let mark = app.descendants(matching: .any)["PinMark-atlas"]
        XCTAssertTrue(mark.waitForExistence(timeout: 5), "Atlas shows no mark")
        let before = app.staticTexts[desk].firstMatch, after = app.staticTexts[scout].firstMatch
        XCTAssertTrue(before.waitForExistence(timeout: 5) && after.exists, "A neighbour lost its bubble")
        shot("pin-mark-between-bubbles")
        XCTAssertLessThan(before.frame.maxX, mark.frame.minX, "Release Desk's bubble covers Atlas's mark")
        XCTAssertGreaterThan(after.frame.minX, mark.frame.maxX, "Scout's bubble covers Atlas's mark")
    }

    /// Someone else's newest post still bubbles, and its face carries no mark.
    func testAnotherPostStillBubbles() throws {
        let asked = "Approve the v2.4 release notes?"
        let unread = "Prices updated on all three plans."
        let app = try launchPins(["desk": ("waiting", asked), "atlas": ("unread", unread)])
        XCTAssertTrue(app.scrollViews["PinnedBotsShelf"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts[asked].firstMatch.waitForExistence(timeout: 5), "A waiting pin no longer says the Bot's post")
        XCTAssertTrue(app.staticTexts[unread].firstMatch.exists, "An unread pin no longer says the Bot's post")
        XCTAssertFalse(app.descendants(matching: .any)["PinMark-desk"].exists, "A bubbled pin also shows a mark")
        XCTAssertFalse(app.descendants(matching: .any)["PinMark-atlas"].exists, "A bubbled pin also shows a mark")
    }

    /// Opening an unread pin and going back leaves it read, as the list's rows are.
    /// Desk is a pinned Bot with its chat, Atlas a pinned Bot whose chat the list
    /// has not loaded, so its pin stays a Bot, and design-review an unpinned chat, the control.
    func testOpeningAnUnreadPinClearsIt() throws {
        continueAfterFailure = true
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        func bot(_ id: String, _ title: String, _ avatar: String, read: Int) -> [String: Any] {
            ["sessionId": id, "teamId": team, "title": title, "avatar": avatar, "avatarBackground": "sky",
             "messageCount": 2, "createdAt": "2026-11-03T08:00:00Z", "lastActiveAt": "2026-11-03T09:40:00Z",
             "isOwner": true, "readOnly": false, "agentRuntime": "claude-code", "activitySeq": 2, "readSeq": read,
             "lastMessage": ["text": "\(title) finished the weekly report."],
             "runtimeState": ["schemaVersion": 2, "epoch": "test", "revision": 1, "state": "idle", "phase": "idle"]]
        }
        responses["GET /agent/conversations"] = ["status": 200, "body": ["conversations": [
            bot("desk", "Release Desk", "07-ada", read: 2), bot("atlas", "Atlas", "16-athena", read: 1),
        ], "nextCursor": NSNull(), "hasMore": false]]
        let post: [String: Any] = [
            "id": "d1", "role": "user", "parts": [["type": "text", "text": "Release Desk finished the weekly report."]],
            "metadata": ["version": 1, "sender": ["type": "agent", "id": "desk", "displayName": "Release Desk"],
                         "sentAt": "2026-11-03T09:40:00.000Z", "sourceSessionId": "desk"],
            "createdAt": "2026-11-03T09:40:00.000Z",
        ]
        var channels = try XCTUnwrap(responses["GET /agent/conversations?kind=channel"] as? [String: Any])
        var listed = try XCTUnwrap(channels["body"] as? [String: Any])
        let chat: [String: Any] = [
            "sessionId": "chat-desk", "teamId": team, "kind": "channel", "title": "", "botId": "desk", "agentSessionIds": ["desk"],
            "messageCount": 1, "createdAt": "2026-11-02T08:00:00Z", "lastActiveAt": "2026-11-03T09:40:00Z",
            "isOwner": true, "readOnly": false, "activitySeq": 3, "readSeq": 2,
            "lastMessage": ["text": "Release Desk finished the weekly report."],
        ]
        listed["conversations"] = [chat] + (try XCTUnwrap(listed["conversations"] as? [[String: Any]]))
        channels["body"] = listed
        responses["GET /agent/conversations?kind=channel"] = channels
        func detail(_ id: String, _ messages: [[String: Any]], activity: Int, read: Int, bot: String) -> [String: Any] {
            ["status": 200, "body": ["sessionId": id, "kind": "channel", "title": "", "botId": bot, "messages": messages,
                                     "messagesFirstIndex": 0, "messageCount": messages.count,
                                     "transcriptUpdatedAt": "2026-11-03T09:40:00.000Z", "isOwner": true, "canManage": true,
                                     "readOnly": false, "activitySeq": activity, "readSeq": read, "timelineEvents": []]]
        }
        responses["GET /agent/conversations/chat-desk"] = detail("chat-desk", [post], activity: 3, read: 2, bot: "desk")
        responses["GET /agent/conversations/chat-desk/agents"] = ["status": 200, "body": ["agents": [["sessionId": "desk", "title": "Release Desk"]]]]
        responses["POST /agent/conversations/chat-desk/read"] = ["status": 200, "body": ["activitySeq": 3, "readSeq": 3]]
        // Atlas has no chat yet: opening its pin makes one.
        responses["POST /agent/channels"] = ["status": 201, "body": ["sessionId": "chat-atlas"]]
        responses["POST /agent/conversations/chat-atlas/agents"] = ["status": 200, "body": ["ok": true]]
        responses["GET /agent/conversations/chat-atlas"] = detail("chat-atlas", [], activity: 0, read: 0, bot: "atlas")
        responses["GET /agent/conversations/chat-atlas/agents"] = ["status": 200, "body": ["agents": [["sessionId": "atlas", "title": "Atlas"]]]]
        responses["POST /agent/conversations/atlas/read"] = ["status": 200, "body": ["activitySeq": 2, "readSeq": 2]]
        responses["POST /agent/conversations/chat-design/read"] = ["status": 200, "body": ["activitySeq": 3, "readSeq": 3]]
        let favorites: [String: Any] = ["entries": [
            ["label": "Release Desk", "href": "/teams/\(team)/agent/chat-desk"],
            ["label": "Atlas", "href": "/teams/\(team)/agent/atlas"],
        ], "revision": 1]
        responses["GET /teams/\(team)/favorites"] = ["status": 200, "body": favorites]
        let live = URL.temporaryDirectory.appending(path: "pin-read-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        defer { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let control = app.staticTexts["design-review"].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 15))
        for id in ["chat-desk", "atlas"] {
            XCTAssertEqual(app.buttons["PinnedBot-\(id)"].value as? String, "Unread posts", "\(id) starts unread")
        }
        shot("pin-read-before")
        for id in ["chat-desk", "atlas"] {
            app.buttons["PinnedBot-\(id)"].tap()
            XCTAssertTrue(app.navigationBars.buttons["BackButton"].waitForExistence(timeout: 10), "\(id) did not open")
            sleep(2)
            shot("pin-read-open-\(id)")
            app.navigationBars.buttons["BackButton"].tap()
            XCTAssertTrue(app.scrollViews["PinnedBotsShelf"].waitForExistence(timeout: 10))
            sleep(2)
            shot("pin-read-back-\(id)")
            XCTAssertEqual(app.buttons["PinnedBot-\(id)"].value as? String, "", "\(id) still reads as unread after opening it")
        }
        control.tap()
        XCTAssertTrue(app.navigationBars.buttons["BackButton"].waitForExistence(timeout: 10))
        sleep(2)
        app.navigationBars.buttons["BackButton"].tap()
        XCTAssertTrue(control.waitForExistence(timeout: 10))
        sleep(2)
        shot("pin-read-after")
        XCTAssertFalse(app.descendants(matching: .any)["Unread posts"].exists, "Something still reads as unread")
    }

    /// Of two adjacent bubbles, one drops over the lower half of its face, as iMessage
    /// staggers them: a question waiting on you, else the newest post, stays on top and
    /// the rest alternate outward. A lone bubble, or bubbles apart, stay on top, and the
    /// shelf keeps its height either way.
    func testAdjacentPinBubblesStagger() throws {
        let desk = "Ready to tag v2.4 when CI is green.", atlas = "Prices updated on all three plans."
        let scout = "Found 3 competitor launches this week.", herald = "Weekly digest sent to 12 subscribers."
        let order = ["atlas", "desk", "scout", "herald"]
        let cases: [(name: String, states: [String: (state: String, text: String)], newest: [String], below: Set<String>)] = [
            ("pin-stagger-single", ["atlas": ("unread", atlas)], order, []),
            ("pin-stagger-apart", ["desk": ("unread", desk), "scout": ("unread", scout)], order, []),
            ("pin-stagger-adjacent", ["desk": ("unread", desk), "atlas": ("unread", atlas)], order, ["desk"]),
            ("pin-stagger-edges", ["scout": ("unread", scout), "herald": ("unread", herald)], order, ["herald"]),
            ("pin-stagger-full-row", ["desk": ("unread", desk), "atlas": ("unread", atlas), "scout": ("unread", scout),
                                      "herald": ("unread", "")], order, ["desk", "scout"]),
            // Release Desk posted last, but Atlas asks a question; Scout at work lends its column.
            ("pin-stagger-waiting-running", ["desk": ("unread", desk), "atlas": ("waiting", "Approve the v2.4 release notes?"),
                                             "scout": ("running", "Still checking the pricing pages.")],
             ["desk", "atlas", "scout", "herald"], ["desk"]),
            ("pin-stagger-attachment", ["scout": ("unread", scout), "herald": ("unread", "")], order, ["herald"]),
        ]
        var height: CGFloat?
        for (name, states, newest, below) in cases {
            let app = try launchPins(states, newest: newest)
            let shelf = app.scrollViews["PinnedBotsShelf"]
            XCTAssertTrue(shelf.waitForExistence(timeout: 15))
            for (id, state) in states where state.state != "running" {
                // An attachment-only post with room says the word in place of text.
                let text = app.staticTexts[state.text.isEmpty ? "Attachment" : state.text].firstMatch
                XCTAssertTrue(text.waitForExistence(timeout: 5), "\(name): \(id) has no bubble")
                // A top bubble ends above the face's top 21pt; a lower one starts below it.
                let line = app.buttons["PinnedBot-\(id)"].frame.minY + 43
                if below.contains(id) {
                    XCTAssertGreaterThan(text.frame.minY, line, "\(name): \(id) should sit over the lower half of its face")
                } else {
                    XCTAssertLessThan(text.frame.maxY, line, "\(name): \(id) should sit above its face")
                }
            }
            height = height ?? shelf.frame.height
            XCTAssertEqual(shelf.frame.height, height, "\(name): the shelf must not grow")
            shot(name)
            app.terminate()
        }
    }

    /// A pinned Bot leaves the list, so its face says what its row would have:
    /// once its chat types, the face's bubble shows the typing dots, and they
    /// go when the turn ends.
    func testAPinnedBotThatStartsAReplyTypesOverItsFace() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        responses["GET /teams/\(team)/favorites"] = ["status": 200, "body": [
            "entries": [["label": "Release notes", "href": "/teams/\(team)/agent/chat-bot-plain"]], "revision": 1]]
        let live = URL.temporaryDirectory.appending(path: "pin-typing-\(UUID()).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        // The preview transport reads the file on every request, so rewriting it is the Bot at work;
        // each state carries a newer revision, as the runtime's do, or the app keeps the older one.
        func write(working: Bool, revision: Int) throws {
            var all = responses
            var list = try XCTUnwrap(all["GET /agent/conversations"] as? [String: Any])
            var body = try XCTUnwrap(list["body"] as? [String: Any])
            var rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
            for i in rows.indices where rows[i]["sessionId"] as? String == "bot-plain" {
                rows[i]["runtimeState"] = working
                    ? ["schemaVersion": 2, "epoch": "test", "revision": revision, "state": "active", "phase": "working", "channelIds": ["chat-bot-plain"]]
                    : ["schemaVersion": 2, "epoch": "test", "revision": revision, "state": "idle", "phase": "idle"]
            }
            body["conversations"] = rows
            list["body"] = body
            all["GET /agent/conversations"] = list
            try JSONSerialization.data(withJSONObject: all).write(to: live, options: .atomic)
        }
        try write(working: false, revision: 1)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        XCTAssertTrue(app.buttons["PinnedBot-chat-bot-plain"].waitForExistence(timeout: 15))
        let typing = app.descendants(matching: .any)["Release notes is thinking"].firstMatch
        XCTAssertFalse(typing.exists, "An idle pin types")
        shot("pin-typing-idle")

        try write(working: true, revision: 2)
        XCTAssertTrue(typing.waitForExistence(timeout: 15), "A pinned Bot that starts a reply shows no typing over its face")
        let face = app.buttons["PinnedBot-chat-bot-plain"].frame
        XCTAssertLessThan(typing.frame.maxY, face.minY + 43, "The typing bubble sits over its face")
        shot("pin-typing-working")

        try write(working: false, revision: 3)
        XCTAssertTrue(typing.waitForNonExistence(timeout: 15), "The typing stays after the turn ends")
        app.terminate()
    }

    private func launchPins(_ states: [String: (state: String, text: String)],
                            newest: [String] = ["atlas", "desk", "scout", "herald"]) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        let bots = [("desk", "Release Desk", "07-ada", "sky"), ("atlas", "Atlas", "16-athena", "sand"),
                    ("scout", "Scout", "25-infanta", "mint"), ("herald", "Herald", "06-beethoven", "lilac")]
        let rows: [[String: Any]] = bots.map { id, title, avatar, tint in
            var row: [String: Any] = [
                "sessionId": id, "teamId": team, "title": title, "avatar": avatar, "avatarBackground": tint,
                "messageCount": 2, "createdAt": "2026-11-03T08:00:00Z",
                "lastActiveAt": "2026-11-03T09:\(43 - (newest.firstIndex(of: id) ?? 3)):00Z",
                "isOwner": true, "readOnly": false, "agentRuntime": "claude-code", "activitySeq": 2, "readSeq": 2,
                "runtimeState": ["schemaVersion": 2, "epoch": "test", "revision": 1, "state": "idle", "phase": "idle"],
            ]
            guard let state = states[id] else { return row }
            // A quiet pin is unread but has no newest post to say.
            if state.state.hasPrefix("mine") { row["lastMessage"] = ["text": state.text, "mine": true] }
            else if state.state != "quiet" { row["lastMessage"] = ["text": state.text] }
            switch state.state {
            case "unread", "quiet", "mine-unread": row["readSeq"] = 1
            // The viewer answered in words while the Bot's question is still open.
            case "mine": row["inputRequests"] = [["id": "q-\(id)", "question": "Which region?", "options": [String](), "askedAt": "2026-11-03T09:40:00Z"]]
            case "waiting": row["inputRequests"] = [["id": "q-\(id)", "question": state.text, "options": [String](), "askedAt": "2026-11-03T09:40:00Z"]]
            default: row["runtimeState"] = ["schemaVersion": 2, "epoch": "test", "revision": 2, "state": "active", "phase": "running"]
            }
            return row
        }
        responses["GET /agent/conversations"] = ["status": 200, "body": ["conversations": rows, "nextCursor": NSNull(), "hasMore": false]]
        let favorites: [String: Any] = ["entries": bots.map { ["label": $0.1, "href": "/teams/\(team)/agent/\($0.0)"] }, "revision": 1]
        responses["GET /teams/\(team)/favorites"] = ["status": 200, "body": favorites]
        let live = URL.temporaryDirectory.appending(path: "pin-bubbles-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let screen = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screen)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["NUPHOS_SHOTS"] {
            try? screen.pngRepresentation.write(to: URL(filePath: dir).appending(path: "\(name).png"))
        }
    }
}
