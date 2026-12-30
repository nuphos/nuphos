import XCTest

/// A Bot whose computer is away says so before anyone posts to it, in its own chat. A group chat
/// says nothing above its composer: its Bots list shows whether each member Bot can reply.
final class BotPresenceUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    private let offline: [String: Any] = ["state": "offline", "reason": "computer_offline"]
    /// The responses the app reads, written again mid-test as the server's answers change.
    private var live: URL!
    private var responses: [String: Any] = [:]

    private func launch(_ edit: (inout [String: Any]) throws -> Void, open title: String) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        live = URL.temporaryDirectory.appending(path: "bot-presence-\(UUID()).json")
        let file: URL = live
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }
        try rewrite(edit)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let row = app.staticTexts[title].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15)); row.tap()
        return app
    }

    private func rewrite(_ edit: (inout [String: Any]) throws -> Void) throws {
        try edit(&responses)
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    /// The Bot's own chat, its Bot owned by the viewer, with the Bot's computer as `presence` says.
    private func botChat(_ presence: [String: Any]) -> (inout [String: Any]) throws -> Void {
        { responses in
            var channel = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
            var body = try XCTUnwrap(channel["body"] as? [String: Any])
            body["botId"] = "bot-plain"
            channel["body"] = body
            responses["GET /agent/conversations/chat-bot-plain"] = channel
            responses["GET /agent/conversations/chat-bot-plain/agents"] = ["status": 200, "body": ["agents": [[
                "sessionId": "bot-plain", "title": "Release notes", "ownerId": "507f1f77bcf86cd799439011",
                "avatar": "02-leonardo", "provider": "claude-code", "presence": presence,
            ]]]]
        }
    }

    private func offlineStrip(in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "The computer running this runtime is offline")).firstMatch
    }

    /// The computer comes back while the chat is open: nothing new is posted, so only
    /// reading who is here again clears the strip and the status line.
    func testBotChatSaysItsComputerIsOfflineAndClearsWhenItComesBack() throws {
        let app = try launch(botChat(offline), open: "Release notes")
        let strip = offlineStrip(in: app)
        XCTAssertTrue(strip.waitForExistence(timeout: 15), "The offline Bot's chat did not say its computer is away")
        XCTAssertTrue(app.staticTexts["Offline"].exists, "The Bot's status line did not say Offline")
        // Inset as the composer under it, not against the screen's edge.
        let switchRuntime = app.buttons["Switch runtime"].firstMatch
        XCTAssertTrue(switchRuntime.exists, "The owner was not offered another runtime")
        XCTAssertGreaterThanOrEqual(switchRuntime.frame.minX - app.frame.minX, 16, "The strip runs against the screen's edge")
        shot("bot-presence-ios-bot-chat")
        try rewrite(botChat(["state": "online"]))
        XCTAssertTrue(strip.waitForNonExistence(timeout: 15), "The chat still says the computer is offline after it came back")
        XCTAssertFalse(app.staticTexts["Offline"].exists, "The Bot's status line still says Offline after its computer came back")
        shot("bot-presence-ios-bot-back-online")
    }

    /// #8830: the computer is connected but the agent is not available on it, so the strip says why.
    func testBotChatSaysWhyItsAgentIsUnavailable() throws {
        let reason = "Codex could not start on this computer: the codex command was not found on the PATH that Nuphos searches. Install the Codex command line tool on Studio Mac, make sure it runs from a new terminal window, then reopen Nuphos there so it can check again."
        let app = try launch(botChat(["state": "offline", "reason": "agent_unavailable", "message": reason]), open: "Release notes")
        // A label past 128 characters cannot be matched by identifier.
        let note = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", String(reason.prefix(80)))).firstMatch
        _ = note.waitForExistence(timeout: 15)
        shot("unavailable-ios-bot-chat")
        XCTAssertTrue(note.exists, "The Bot's chat did not say why its agent is unavailable")
        XCTAssertFalse(offlineStrip(in: app).exists, "A connected computer was called offline")
    }

    /// A group chat with Riley's Bot whose computer is away, the viewer's own Bot that is signed
    /// out, a Bot whose owner is not in the chat and whose runtime was deleted, and a Bot that is online.
    private func groupChat(_ responses: inout [String: Any]) throws {
        let id = "chat-bot-box"
        var listing = try XCTUnwrap(responses["GET /agent/conversations?kind=channel"] as? [String: Any])
        var listingBody = try XCTUnwrap(listing["body"] as? [String: Any])
        var rows = try XCTUnwrap(listingBody["conversations"] as? [[String: Any]])
        let index = try XCTUnwrap(rows.firstIndex { $0["sessionId"] as? String == id })
        rows[index]["title"] = "Launch planning"
        let faces: [[String: Any]] = [
            ["id": "scribe", "name": "Scribe", "agent": ["avatar": "07-ada", "provider": "claude-code"]],
            ["id": "quill", "name": "Quill", "agent": ["avatar": "09-frida", "provider": "claude-code"]],
            ["id": "mozart", "name": "Mozart", "agent": ["avatar": "11-mozart", "provider": "claude-code"]],
            ["id": "newton", "name": "Newton", "agent": ["avatar": "12-newton", "provider": "claude-code"]],
            ["id": "atlas", "name": "Atlas", "agent": ["avatar": "02-leonardo", "provider": "claude-code"]],
        ]
        rows[index]["faces"] = faces
        listingBody["conversations"] = rows
        listing["body"] = listingBody
        responses["GET /agent/conversations?kind=channel"] = listing
        var channel = try XCTUnwrap(responses["GET /agent/conversations/\(id)"] as? [String: Any])
        var body = try XCTUnwrap(channel["body"] as? [String: Any])
        body["title"] = "Launch planning"
        body["group"] = true
        body["faces"] = faces
        channel["body"] = body
        responses["GET /agent/conversations/\(id)"] = channel
        responses["GET /agent/conversations/\(id)/agents"] = ["status": 200, "body": ["agents": [
            ["sessionId": "scribe", "title": "Scribe", "ownerId": "riley", "avatar": "07-ada",
             "provider": "claude-code", "presence": offline.merging([
                "message": "The computer this Bot runs on is asleep or disconnected."]) { $1 }],
            ["sessionId": "quill", "title": "Quill", "ownerId": "507f1f77bcf86cd799439011", "avatar": "09-frida",
             "provider": "claude-code", "presence": [
                "state": "offline", "reason": "sign_in_required", "message": "This Bot is signed out on its computer."]],
            ["sessionId": "mozart", "title": "Mozart", "ownerId": "someone-else", "avatar": "11-mozart",
             "provider": "claude-code", "presence": ["state": "offline", "reason": "runtime_deleted"]],
            // A reset still ahead adds when it can reply again.
            ["sessionId": "newton", "title": "Newton", "ownerId": "507f1f77bcf86cd799439011", "avatar": "12-newton",
             "provider": "claude-code", "presence": [
                "state": "offline", "reason": "usage_limit", "message": "This Bot ran out of usage.",
                "resetsAt": Date.now.addingTimeInterval(3 * 3600 + 25 * 60).formatted(.iso8601)]],
            ["sessionId": "atlas", "title": "Atlas", "ownerId": "someone-else", "avatar": "02-leonardo",
             "provider": "claude-code", "presence": ["state": "online"]],
        ]]]
        let people: [[String: Any]] = [
            ["id": "507f1f77bcf86cd799439011", "name": "Jordan Lee", "email": "jordan@example.com", "avatarURL": "",
             "isOwner": true, "role": "owner"],
            ["id": "riley", "name": "Riley Chen", "email": "riley@example.com", "avatarURL": "", "isOwner": false, "role": "reply"],
        ]
        responses["GET /agent/conversations/\(id)/participants"] = ["status": 200, "body": ["generalAccess": "none", "participants": people]]
    }

    /// #7214: each Bot that cannot reply shows the backend's sentence under its name, and one plain
    /// sentence when the backend sent none. The notes shot is named for the appearance it shows, which
    /// is the simulator's: `XCUIDevice.appearance` does not reach the app on the CI runtime.
    func testGroupChatSaysNothingOfAnOfflineBotAndSaysWhyEachBotCannotReply() throws {
        let app = try launch(groupChat, open: "Launch planning")
        XCTAssertTrue(app.buttons["bot-details-entry"].waitForExistence(timeout: 15))
        app.buttons["bot-details-entry"].tap()
        let scribe = app.descendants(matching: .any)["channel.bot.scribe"]
        XCTAssertTrue(scribe.waitForExistence(timeout: 10), "The group chat's Bots did not open")
        XCTAssertTrue(scribe.label.contains("Offline"), scribe.label)
        XCTAssertTrue(app.descendants(matching: .any)["channel.bot.atlas"].label.contains("Online"))
        shot("bot-presence-ios-group-bots")
        let asleep = "The computer this Bot runs on is asleep or disconnected."
        XCTAssertTrue(waitForLabel(scribe, containing: asleep), scribe.label)
        XCTAssertTrue(app.descendants(matching: .any)["channel.bot.quill"].label.contains("This Bot is signed out on its computer."))
        XCTAssertTrue(app.descendants(matching: .any)["channel.bot.mozart"].label.contains("This Bot can’t reply right now."))
        let newton = app.descendants(matching: .any)["channel.bot.newton"].label
        XCTAssertTrue(newton.contains("This Bot ran out of usage. It can reply again in 3h 2"), newton) // "3h 25m", less the test's own minutes
        XCTAssertFalse(app.descendants(matching: .any)["channel.bot.atlas"].label.contains("This Bot"),
                       "A Bot that can reply carries a note")
        sleep(2)
        let screen = app.screenshot()
        let attachment = XCTAttachment(screenshot: screen)
        attachment.name = "bot-presence-ios-group-bots-notes-\(meanBrightness(screen.image) < 0.5 ? "dark" : "light")"
        attachment.lifetime = .keepAlways
        add(attachment)
        // The chat has read Scribe as offline by now, and says nothing of it above the composer.
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(scribe.waitForNonExistence(timeout: 10), "The group chat's Bots did not close")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label ENDSWITH %@", "’s computer is offline.")).firstMatch.exists,
                       "The group chat named a member Bot whose computer is away")
        XCTAssertFalse(offlineStrip(in: app).exists, "The group chat showed a Bot chat's strip")
        shot("bot-presence-ios-group-chat")
    }

    private func waitForLabel(_ element: XCUIElement, containing text: String, timeout: TimeInterval = 10) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while !element.label.contains(text), Date() < end { usleep(200_000) }
        return element.label.contains(text)
    }

    /// The screen's average brightness, from 0 for black to 1 for white.
    private func meanBrightness(_ image: UIImage) -> CGFloat {
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        context?.interpolationQuality = .medium
        if let image = image.cgImage { context?.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1)) }
        return CGFloat(Int(pixel[0]) + Int(pixel[1]) + Int(pixel[2])) / (3 * 255)
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
