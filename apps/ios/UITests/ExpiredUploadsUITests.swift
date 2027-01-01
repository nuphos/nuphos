import XCTest

/// Files someone sent stay in their message after they can no longer be read, and say why:
/// gone for good, or a failed read that Retry may fix. Uses a copy of an offline fixture,
/// rewritten mid-test: the preview transport reads it on every request.
final class ExpiredUploadsUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private static let expired = "File expired — no longer available."
    private static let unopened = "Couldn't open the file. Try again."
    /// What the backend answers for each group, by file name.
    private static let groups: [(id: String, file: String, status: Int, code: String)] = [
        ("0123456789abcdef01234561", "garden.jpg", 410, "transfer_expired"),
        ("0123456789abcdef01234562", "plan.txt", 404, "transfer_not_found"),
        ("0123456789abcdef01234563", "notes.txt", 500, "internal_error"),
        ("0123456789abcdef01234564", "budget.csv", 404, "not_found"),
    ]

    override func setUp() { continueAfterFailure = false }

    func testUploadsInATaskSayWhyTheyCannotBeRead() throws {
        let base = try fixture("dock-responses.json")
        let write = { (readable: Bool) throws -> URL in
            var responses = base
            try Self.edit(&responses, "GET /agent/conversations/dock-a") { body in
                var messages = try XCTUnwrap(body["messages"] as? [[String: Any]])
                messages[0]["parts"] = [["type": "text", "text": "Use [Image #1] and the three files."]]
                    + Self.groups.map { Self.upload($0.id, $0.file) }
                body["messages"] = messages
            }
            for group in Self.groups {
                let failed = !(readable && group.file == "notes.txt")
                responses["GET /teams/\(Self.team)/file-transfers/\(group.id)/download"] = failed
                    ? Self.refusal(group.status, group.code) : Self.readable(group.id, group.file)
            }
            return try self.save(responses, "expired-uploads-live.json")
        }
        let app = launch(try write(false), ["-open-links", "https://nuphos.ai/teams/\(Self.team)/agent/dock-a"])

        XCTAssertTrue(tile(app, "garden.jpg").waitForExistence(timeout: 30), "The message never showed")
        for name in ["garden.jpg", "plan.txt"] {
            XCTAssertTrue(tile(app, name, says: Self.expired).waitForExistence(timeout: 10), "\(name) does not say it expired")
        }
        for name in ["notes.txt", "budget.csv"] {
            XCTAssertTrue(tile(app, name, says: "Unavailable").waitForExistence(timeout: 10), "\(name) does not say it is unavailable")
            XCTAssertFalse(tile(app, name, says: Self.expired).exists, "\(name) says it expired, but its read only failed")
        }
        let retry = app.buttons.matching(NSPredicate(format: "label == 'Retry'"))
        XCTAssertEqual(retry.count, 2, "Only a failed read offers Retry")
        shot("task-uploads")

        _ = try write(true)
        retry.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["Open notes.txt"].waitForExistence(timeout: 10), "Retry did not bring the file back")
        XCTAssertTrue(tile(app, "notes.txt", says: "Unavailable").waitForNonExistence(timeout: 5), "The file still says it is unavailable")
        shot("task-uploads-retried")
    }

    func testAnExpiredUploadInAChatSaysSo() throws {
        var responses = try fixture("channel-responses.json")
        responses["GET /agent/conversations/chat-release/attachments/g-photo"] = Self.refusal(410, "transfer_expired")
        let app = launch(try save(responses, "expired-chat-upload-live.json"), [])
        app.staticTexts["release-planning"].firstMatch.tap()

        XCTAssertTrue(tile(app, "crash.png", says: Self.expired).waitForExistence(timeout: 15), "The expired file does not say so")
        XCTAssertFalse(app.buttons["Retry"].exists, "An expired file offers a Retry that never works")
        shot("chat-upload")
    }

    /// A chat's 404 can also mean its attachment was not found, which is no word on its expiry.
    func testAMissingAttachmentInAChatOffersRetry() throws {
        let attachment = "GET /agent/conversations/chat-release/attachments/g-photo"
        let base = try fixture("channel-responses.json")
        // `held` keeps the chat's own refresh waiting, so only Retry can read the file again.
        let write = { (readable: Bool, held: Bool) throws -> URL in
            var responses = base
            if !readable { responses[attachment] = Self.refusal(404, "not_found") }
            if held {
                let key = "GET /agent/conversations/chat-release/agents"
                var agents = try XCTUnwrap(responses[key] as? [String: Any])
                agents["delayMs"] = 60_000
                responses[key] = agents
            }
            return try self.save(responses, "missing-chat-upload-live.json")
        }
        let app = launch(try write(false, false), [])
        app.staticTexts["release-planning"].firstMatch.tap()

        let unavailable = tile(app, "crash.png", says: "Unavailable")
        XCTAssertTrue(unavailable.waitForExistence(timeout: 15), "The missing file does not say it is unavailable")
        XCTAssertFalse(tile(app, "crash.png", says: Self.expired).exists, "The missing file says it expired")
        let retry = app.buttons.matching(NSPredicate(format: "label == 'Retry'"))
        XCTAssertEqual(retry.count, 1, "The missing file does not offer Retry")
        shot("chat-missing")

        _ = try write(false, true)
        // A refresh already on its way ends before the file can be read.
        Thread.sleep(forTimeInterval: 2)
        _ = try write(true, true)
        let photo = app.buttons["Open crash.png"]
        XCTAssertFalse(photo.waitForExistence(timeout: 5), "The file came back before Retry, so this proves nothing about it")
        retry.firstMatch.tap()
        XCTAssertTrue(photo.waitForExistence(timeout: 10), "Retry did not bring the file back")
        XCTAssertTrue(unavailable.waitForNonExistence(timeout: 5), "The file still says it is unavailable")
        shot("chat-missing-retried")
    }

    /// A Markdown file that could be read when its message opened, and no longer can when it is tapped.
    func testMarkdownGoneSinceTheTaskOpenedOffersNoRetry() throws {
        let (app, write) = try openGuide()
        for (status, code) in [(410, "transfer_expired"), (404, "transfer_not_found")] {
            _ = try write(Self.refusal(status, code))
            app.buttons["Open guide.md"].tap()
            XCTAssertTrue(app.staticTexts[Self.expired].waitForExistence(timeout: 10), "The preview does not say the file expired after \(code)")
            XCTAssertFalse(app.buttons["Retry"].exists, "The preview offers a Retry that never works after \(code)")
            shot("markdown-\(code)")
            app.buttons["Close"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts[Self.expired].waitForNonExistence(timeout: 5), "The preview did not close")
        }
    }

    func testMarkdownThatFailedToReadOpensAfterRetry() throws {
        let (app, write) = try openGuide()
        _ = try write(Self.refusal(500, "internal_error"))
        app.buttons["Open guide.md"].tap()
        XCTAssertTrue(app.staticTexts[Self.unopened].waitForExistence(timeout: 10), "The preview does not say the file could not be opened")
        XCTAssertFalse(app.staticTexts[Self.expired].exists, "The preview says the file expired, but its read only failed")
        shot("markdown-failed")

        _ = try write(nil)
        app.buttons["Retry"].tap()
        // The picture behind the link is no text, so the file opens as one with no preview.
        XCTAssertTrue(app.staticTexts["Preview unavailable"].waitForExistence(timeout: 10), "Retry did not open the file")
        XCTAssertFalse(app.staticTexts[Self.unopened].exists, "The preview still says the file could not be opened")
    }

    /// One message's files share a card, so another file's failure must not decide what this one says.
    func testMarkdownInAChatSaysOnlyWhatHappenedToIt() throws {
        let path = "GET /agent/conversations/chat-release/attachments/"
        var base = try fixture("channel-responses.json")
        try Self.edit(&base, "GET /agent/conversations/chat-release") { body in
            var messages = try XCTUnwrap(body["messages"] as? [[String: Any]])
            let index = try XCTUnwrap(messages.firstIndex { $0["id"] as? String == "m5" })
            var parts = try XCTUnwrap(messages[index]["parts"] as? [[String: Any]])
            parts.insert(Self.upload("g-guide", "guide.md"), at: 1)
            messages[index]["parts"] = parts
            body["messages"] = messages
        }
        base[path + "g-guide"] = Self.readable("g-guide", "guide.md")
        let write = { [base] (changed: [String: [String: Any]]) throws -> URL in
            var responses = base
            for (group, answer) in changed { responses[path + group] = answer }
            return try self.save(responses, "markdown-chat-live.json")
        }
        let app = launch(try write([:]), [])
        app.staticTexts["release-planning"].firstMatch.tap()
        let guide = app.buttons["Open guide.md"]
        XCTAssertTrue(guide.waitForExistence(timeout: 15), "The file never showed")

        _ = try write(["g-guide": Self.refusal(500, "internal_error"), "g-photo": Self.refusal(410, "transfer_expired")])
        guide.tap()
        XCTAssertTrue(app.staticTexts[Self.unopened].waitForExistence(timeout: 10), "The other file's expiry hid that this one only failed")
        XCTAssertTrue(app.buttons["Retry"].exists, "A failed read offers no Retry")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts[Self.unopened].waitForNonExistence(timeout: 5), "The preview did not close")

        _ = try write(["g-guide": Self.refusal(410, "transfer_expired")])
        guide.tap()
        XCTAssertTrue(app.staticTexts[Self.expired].waitForExistence(timeout: 10), "The file expired, but its preview does not say so")
        XCTAssertFalse(app.buttons["Retry"].exists, "The preview offers a Retry that never works")
        shot("markdown-chat-expired")
    }

    /// A Task whose message has a Markdown file that can be read; `write` changes what its next read answers, nil for the file.
    private func openGuide() throws -> (XCUIApplication, ([String: Any]?) throws -> URL) {
        let id = Self.groups[0].id
        var base = try fixture("dock-responses.json")
        try Self.edit(&base, "GET /agent/conversations/dock-a") { body in
            var messages = try XCTUnwrap(body["messages"] as? [[String: Any]])
            messages[0]["parts"] = [["type": "text", "text": "Here is the guide."]] + [Self.upload(id, "guide.md")]
            body["messages"] = messages
        }
        let write = { [base] (answer: [String: Any]?) throws -> URL in
            var responses = base
            responses["GET /teams/\(Self.team)/file-transfers/\(id)/download"] = answer ?? Self.readable(id, "guide.md")
            return try self.save(responses, "markdown-task-live.json")
        }
        let app = launch(try write(nil), ["-open-links", "https://nuphos.ai/teams/\(Self.team)/agent/dock-a"])
        XCTAssertTrue(app.buttons["Open guide.md"].waitForExistence(timeout: 30), "The file never showed")
        return (app, write)
    }

    /// The file's tile, read out as one element: its name, then what it says.
    private func tile(_ app: XCUIApplication, _ name: String, says reason: String = "") -> XCUIElement {
        let format = reason.isEmpty ? "label BEGINSWITH %@" : "label BEGINSWITH %@ AND label CONTAINS %@"
        return app.descendants(matching: .any).matching(NSPredicate(format: format, argumentArray: reason.isEmpty ? [name] : [name, reason])).firstMatch
    }

    private static func upload(_ id: String, _ file: String) -> [String: Any] {
        ["type": "transfer-upload", "groupId": id, "status": "ready", "files": [["fileName": file, "size": 120_000, "status": "ready"]]]
    }

    private static func refusal(_ status: Int, _ code: String) -> [String: Any] {
        ["status": status, "body": ["error": ["code": code, "message": "The files could not be read"]]]
    }

    private static func readable(_ id: String, _ file: String) -> [String: Any] {
        ["status": 200, "body": ["groupId": id, "createdAt": "2026-11-03T09:00:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
                                 "files": [["id": "f-\(id)", "fileName": file, "contentType": "text/plain", "status": "ready",
                                            "downloadUrl": "file://$FIXTURE_DIR/media/wide.png"]]]]
    }

    private static func edit(_ responses: inout [String: Any], _ key: String, _ change: (inout [String: Any]) throws -> Void) throws {
        var response = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(response["body"] as? [String: Any])
        try change(&body)
        response["body"] = body
        responses[key] = response
    }

    private var fixtures: URL {
        URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures")
    }

    private func fixture(_ name: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appending(path: name))) as? [String: Any])
    }

    private func save(_ responses: [String: Any], _ name: String) throws -> URL {
        let live = fixtures.appending(path: name)
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }
        return live
    }

    private func launch(_ responses: URL, _ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-AppleInterfaceStyle", "Light"] + arguments
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": responses.path]
        app.launch()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 3) { allow.tap() }
        return app
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
