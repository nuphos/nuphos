import XCTest

/// In a group chat, `@` offers the other people in it before the Bots, and a post says who it
/// mentions (#8656). Offline fixture.
final class PeopleMentionUITests: XCTestCase {
    private let chat = "chat-bot-box"
    private let me = "507f1f77bcf86cd799439011"
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private var live: URL!
    private var sent: URL!
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        live = URL.temporaryDirectory.appending(path: "people-mention-\(UUID()).json")
        sent = URL.temporaryDirectory.appending(path: "people-mention-sent-\(UUID()).jsonl")
        addTeardownBlock { [live, sent] in
            try? FileManager.default.removeItem(at: live!)
            try? FileManager.default.removeItem(at: sent!)
        }
    }

    func testAtOffersTheChatsPeopleFirst() throws {
        // Morgan is on the team but not in the chat.
        try openChat(here: [me, "riley", "sam"], team: [
            member(me, "Jordan Lee"), member("riley", "Riley Chen", username: "rchen"), member("sam", ""), member("morgan", "Morgan Diaz"),
        ])
        type("@")
        let riley = row("Riley Chen", "riley@example.com")
        XCTAssertTrue(riley.waitForExistence(timeout: 10), "`@` does not offer the other person in the chat")
        let sam = row("sam@example.com", "")
        XCTAssertTrue(sam.exists, "Someone without a name is not offered by their email")
        XCTAssertTrue(planner.exists, "The chat's Bot is no longer offered")
        XCTAssertTrue(riley.frame.minY < sam.frame.minY && sam.frame.minY < planner.frame.minY, "People are not listed before the Bots")
        XCTAssertFalse(row("Jordan Lee", "\(me)@example.com").exists, "`@` offers the viewer")
        XCTAssertFalse(row("Morgan Diaz", "morgan@example.com").exists, "`@` offers a teammate who is not in the chat")
        shot("people-mention-list")

        type("rch")
        XCTAssertTrue(planner.waitForNonExistence(timeout: 5), "Typing did not narrow the list")
        XCTAssertTrue(riley.exists, "A username does not find its person")
        riley.tap()
        assertField("@Riley Chen ", "The picked person does not read as their name")
        shot("people-mention-picked")
        type("can you look?")
        XCTAssertEqual(try post()["mentions"] as? [String], ["riley"], "The post does not say who it mentions")
    }

    func testADeletedMentionIsNotSent() throws {
        try openChat(here: [me, "riley", "sam"], team: [member(me, "Jordan Lee"), member("riley", "Riley Chen"), member("sam", "Sam Ortiz")])
        type("@")
        XCTAssertTrue(row("Riley Chen", "riley@example.com").waitForExistence(timeout: 10), "`@` does not offer the other person in the chat")
        row("Riley Chen", "riley@example.com").tap()
        type("and @sam")
        XCTAssertTrue(row("Sam Ortiz", "sam@example.com").waitForExistence(timeout: 5), "A second `@` offers no one")
        row("Sam Ortiz", "sam@example.com").tap()
        assertField("@Riley Chen and @Sam Ortiz ")
        // One key at a time, as in ComposerReturnUITests: a run of deletes typed at once can drop keys.
        var draft = "@Riley Chen and @Sam Ortiz "
        for _ in "@Sam Ortiz " {
            type(XCUIKeyboardKey.delete.rawValue)
            draft.removeLast()
            assertField(draft)
        }
        for key in "all" {
            type(String(key))
            draft.append(key)
            assertField(draft)
        }
        assertField("@Riley Chen and all")
        XCTAssertEqual(try post()["mentions"] as? [String], ["riley"], "A deleted mention was sent, or the one left was not")
    }

    /// Six people at most, and the Bots stay under them; anyone else is reached by typing.
    func testManyPeopleLeaveRoomForTheBots() throws {
        let people = (1...8).map { member("p\($0)", "Person \($0)") }
        try openChat(here: [me] + (1...8).map { "p\($0)" }, team: [member(me, "Jordan Lee")] + people)
        type("@")
        XCTAssertTrue(row("Person 1", "p1@example.com").waitForExistence(timeout: 10), "`@` does not offer the other people in the chat")
        XCTAssertFalse(row("Person 7", "p7@example.com").exists, "More than six people are listed")
        for _ in 0..<3 where !(planner.exists && planner.isHittable) { row("Person 4", "p4@example.com").swipeUp() }
        XCTAssertTrue(planner.isHittable, "The people push the chat's Bot out of the list")
        XCTAssertTrue(field.isHittable, "The list covers the field")
        shot("people-mention-many")
        type("p8")
        XCTAssertTrue(row("Person 8", "p8@example.com").waitForExistence(timeout: 5), "Typing does not reach someone past the sixth")
    }

    /// However many rows the list has, its first person is below the header, on a small iPhone too.
    func testTheFirstPersonIsNeverUnderTheHeader() throws {
        let people = (1...6).map { member("p\($0)", "Person \($0)") }
        try openChat(here: [me] + (1...6).map { "p\($0)" }, team: [member(me, "Jordan Lee")] + people)
        type("@")
        checkFirst("Nine")
        type("p") // Six people, Launch planner and Sign-in helper.
        XCTAssertTrue(row("Release notes", "Claude Code").waitForNonExistence(timeout: 5), "Typing did not narrow the list")
        checkFirst("Eight")
        type("er") // Six people and Sign-in helper.
        XCTAssertTrue(planner.waitForNonExistence(timeout: 5), "Typing did not narrow the list")
        checkFirst("Seven")
        shot("people-mention-seven")
        first.tap()
        assertField("@Person 1 ")
    }

    /// Fewer rows are taller at the largest text size, so there the list scrolls too.
    func testTheFirstPersonIsNeverUnderTheHeaderAtTheLargestText() throws {
        let people = (1...4).map { member("p\($0)", "Person \($0)") }
        try openChat(here: [me] + (1...4).map { "p\($0)" }, team: [member(me, "Jordan Lee")] + people,
                     arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        type("@p") // Four people, Launch planner and Sign-in helper.
        checkFirst("Six")
        shot("people-mention-largest-text")
        let latest = app.buttons["chat.latest"]
        if latest.exists {
            XCTAssertGreaterThanOrEqual(latest.frame.minY, app.navigationBars.firstMatch.frame.maxY, "Scroll to latest is over the header")
        }
        let latest = app.buttons["chat.latest"]
        if latest.exists {
            XCTAssertGreaterThanOrEqual(latest.frame.minY, app.navigationBars.firstMatch.frame.maxY, "Scroll to latest is over the header")
        }
        type("erson") // The people only.
        XCTAssertTrue(helper.waitForNonExistence(timeout: 5), "Typing did not narrow the list")
        checkFirst("Four")
        let low = field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: -40))
        let high = app.navigationBars.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1))
        let last = row("Person 4", "p4@example.com")
        for _ in 0..<8 where !last.isHittable { low.press(forDuration: 0.05, thenDragTo: high) }
        XCTAssertTrue(last.isHittable, "The last person cannot be reached")
        for _ in 0..<8 where !first.isHittable { high.withOffset(CGVector(dx: 0, dy: 30)).press(forDuration: 0.05, thenDragTo: low) }
        first.tap()
        assertField("@Person 1 ")
    }

    /// Tapping the field restarts the read of the chat's people. The one it gave up must not count as a chat of only Bots.
    func testTappingTheFieldWhilePeopleLoadStillListsThem() throws {
        try openChat(here: [me, "riley"], team: [member(me, "Jordan Lee"), member("riley", "Riley Chen")])
        // The Bots are known from here on, so only the people are still to come when the chat opens again.
        type("@")
        XCTAssertTrue(planner.waitForExistence(timeout: 10), "`@` does not offer the chat's Bot")
        type(XCUIKeyboardKey.delete.rawValue)
        app.navigationBars.buttons["BackButton"].tap()
        let entry = app.staticTexts["Launch review"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        try slowPeople()
        entry.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        type("@")
        let riley = row("Riley Chen", "riley@example.com")
        let deadline = Date().addingTimeInterval(20)
        while !riley.exists, Date() < deadline {
            // Asked again, so a list that opens between the two questions does not count.
            if planner.exists, !riley.exists {
                shot("people-mention-only-bots-while-loading")
                return XCTFail("`@` lists the Bots as if no one else were in the chat")
            }
        }
        XCTAssertTrue(riley.exists, "The people never came")
        XCTAssertTrue(planner.exists, "The chat's Bot is not listed with the people")
    }

    func testAChatOfOnlyBotsIsUnchanged() throws {
        try openChat(here: [me], team: [member(me, "Jordan Lee"), member("riley", "Riley Chen")])
        type("@")
        XCTAssertTrue(planner.waitForExistence(timeout: 10), "`@` does not offer the chat's Bot")
        XCTAssertFalse(row("Riley Chen", "riley@example.com").exists, "`@` offers someone who is not in the chat")
        shot("people-mention-only-bots")
        planner.tap()
        assertField("@Launch planner ")
        type("hi")
        XCTAssertNil(try post()["mentions"], "A post that mentions no one names someone")
    }

    // MARK: - Fixture

    private var planner: XCUIElement { row("Launch planner", "Claude Code") }
    private var helper: XCUIElement { row("Sign-in helper", "Claude Code") }
    private var first: XCUIElement { row("Person 1", "p1@example.com") }
    private var field: XCUIElement { [app.textFields.firstMatch, app.textViews.firstMatch].first { $0.exists } ?? app.textFields.firstMatch }

    private func row(_ title: String, _ detail: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ AND value == %@", title, detail)).firstMatch
    }

    private func type(_ text: String) { field.typeText(text) }

    /// The app can still be handling the last keys when `typeText` returns, so wait for the exact text.
    private func assertField(_ expected: String, _ message: String = "", line: UInt = #line) {
        _ = XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", expected), object: field)], timeout: 10)
        XCTAssertEqual(field.value as? String, expected, message, line: line)
    }

    private func checkFirst(_ rows: String, line: UInt = #line) {
        XCTAssertTrue(first.waitForExistence(timeout: 10), "\(rows) rows: `@` does not offer the other people in the chat", line: line)
        XCTAssertGreaterThanOrEqual(first.frame.minY, app.navigationBars.firstMatch.frame.maxY, "\(rows) rows: the header covers the first person", line: line)
        XCTAssertTrue(first.isHittable, "\(rows) rows: the first person cannot be tapped", line: line)
    }

    private func member(_ id: String, _ name: String, username: String = "") -> [String: Any] {
        ["id": id, "name": name, "email": "\(id)@example.com", "username": username, "avatarURL": "", "role": "MEMBER"]
    }

    private func openChat(here: [String], team members: [[String: Any]], arguments: [String] = []) throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        for key in ["GET /agent/conversations?kind=channel", "GET /agent/conversations/\(chat)"] {
            var entry = try XCTUnwrap(responses[key] as? [String: Any], key)
            var body = try XCTUnwrap(entry["body"] as? [String: Any], key)
            let named = { (chat: [String: Any]) in chat.merging(["title": "Launch review", "group": true]) { $1 } }
            if let rows = body["conversations"] as? [[String: Any]] {
                body["conversations"] = rows.map { $0["sessionId"] as? String == chat ? named($0) : $0 }
            } else {
                body = named(body)
            }
            entry["body"] = body
            responses[key] = entry
        }
        let set = { (key: String, body: [String: Any]) in responses[key] = ["status": 200, "body": body] }
        set("GET /agent/conversations/\(chat)/agents", ["agents": [
            ["sessionId": "scribe", "title": "Launch planner", "ownerId": me, "avatar": "07-ada", "provider": "claude-code", "presence": ["state": "online"]],
        ]])
        set("GET /agent/conversations/\(chat)/participants", ["generalAccess": "none", "participants": members.filter { here.contains($0["id"] as? String ?? "") }
            .map { $0.merging(["isOwner": $0["id"] as? String == me, "role": $0["id"] as? String == me ? "owner" : "reply"]) { $1 } }])
        set("GET /teams/\(team)/members", ["members": members])
        set("POST /agent/conversations/\(chat)/channel-messages", [:])
        try JSONSerialization.data(withJSONObject: responses).write(to: live)

        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"] + arguments
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": sent.path]
        app.launch()
        let entry = app.staticTexts["Launch review"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 15)); entry.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 10), "The chat did not load")
        field.tap()
        if app.buttons["Continue"].waitForExistence(timeout: 2) { app.buttons["Continue"].tap() }
    }

    /// From now on the chat's people take four seconds. The app reads the file at every request.
    private func slowPeople() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        for key in ["GET /agent/conversations/\(chat)/participants", "GET /teams/\(team)/members"] {
            var entry = try XCTUnwrap(responses[key] as? [String: Any], key)
            entry["delayMs"] = 4000
            responses[key] = entry
        }
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    /// Sends the draft; what the app posted.
    private func post() throws -> [String: Any] {
        app.buttons["Send"].firstMatch.tap()
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            let lines = (try? String(contentsOf: sent, encoding: .utf8))?.split(separator: "\n") ?? []
            let posts = lines.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .filter { $0["request"] as? String == "POST /agent/conversations/\(chat)/channel-messages" }
            if let body = posts.last?["body"] as? [String: Any] { return body }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        XCTFail("Nothing was posted")
        return [:]
    }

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
