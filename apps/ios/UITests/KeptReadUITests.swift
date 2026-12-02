import XCTest

/// A chat that opens on the read an earlier launch kept waits for the conversation to be
/// read again before it sends: the kept copy may be missing what was added elsewhere, and
/// a turn built on it, and the sync after that turn, would write that copy back over what
/// the server holds (#5645). Uses the offline push fixture, so it never contacts the
/// backend.
final class KeptReadUITests: XCTestCase {
    private let detail = "GET /agent/conversations/push-a"
    private let fixture = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "tests/fixtures/push-responses.json")
    private var live: URL!
    /// What the app sent, one JSON line per request with a body (`NUPHOS_PREVIEW_REQUESTS`).
    private var sent: URL!
    private var responses: [String: Any] = [:]
    /// The kept read these launches share, and no other run opens on.
    private let run = UUID().uuidString
    private let app = XCUIApplication()
    private var cells: XCUIElementQuery { app.collectionViews["chat.transcript"].cells }
    private var sendButton: XCUIElement { app.buttons["Send"].firstMatch }
    /// The line a chat on its kept copy shows while the conversation is read again.
    private let checking = "Checking for new messages…"
    /// The message the server has and the kept copy does not.
    private let laptop = NSPredicate(format: "label CONTAINS %@", "Sent from the laptop")

    override func setUpWithError() throws {
        continueAfterFailure = false
        live = fixture.deletingLastPathComponent().appending(path: "kept-read-live-\(UUID().uuidString).json")
        // Outside the repository: the app may still send something after the test removes it.
        sent = URL.temporaryDirectory.appending(path: "kept-read-sent-\(UUID().uuidString).jsonl")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        // The fixture lists its two as chats too; here they are Tasks only.
        responses["GET /agent/conversations?kind=channel"] = ["status": 200, "body": ["conversations": [Any]()]]
        // A turn that starts stays on its way, as a stream does, so the test sees it go.
        responses["POST /agent/chat"] = ["status": 200, "body": [:], "delayMs": 30000,
                                         "headers": ["Content-Type": "text/event-stream"]]
        addTeardownBlock { [live, sent] in
            try? FileManager.default.removeItem(at: live!)
            try? FileManager.default.removeItem(at: sent!)
        }
    }

    func testAChatOnItsKeptReadWaitsForTheReadBeforeSending() throws {
        try serve()
        launch()
        open("Preview push-a")
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 20), "The chat did not load")
        app.terminate()

        // Opened again on the copy this device kept, with the laptop's message now on the
        // server's copy and the read of it held: the kept copy does not have that message.
        try serve(detail, delayMs: 30000) {
            $0["messages"] = ($0["messages"] as? [Any] ?? []) + [[
                "id": "m-laptop", "role": "user",
                "parts": [["type": "text", "text": "Sent from the laptop"]],
            ]]
        }
        launch()
        open("Preview push-a")
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 5), "The reopened chat waited on its read")
        XCTAssertFalse(app.descendants(matching: .any).matching(laptop).firstMatch.exists,
                       "The kept copy already had the laptop's message")

        // Typed and ready to go, but the composer stays closed until the read lands.
        let composer = app.textViews.firstMatch
        composer.tap()
        if app.buttons["Continue"].waitForExistence(timeout: 2) { app.buttons["Continue"].tap() }
        composer.typeText("Sent while the chat was still being read")
        XCTAssertTrue(sendButton.waitForExistence(timeout: 5), "The composer has no send button")
        XCTAssertFalse(sendButton.isEnabled, "A chat on the copy it kept would send on that copy")
        XCTAssertNil(try sentBody("POST /agent/chat"), "A turn started on the copy it kept")
        XCTAssertTrue(app.staticTexts[checking].exists, "The chat did not say it was being read again")
        attach("kept-read-waiting")

        // The next read lands: the laptop's message arrives and the composer opens, so
        // nothing is held beyond the one read.
        try serve(detail)
        XCTAssertTrue(app.descendants(matching: .any).matching(laptop).firstMatch.waitForExistence(timeout: 20),
                      "The read never replaced the kept copy")
        XCTAssertFalse(app.staticTexts[checking].exists, "The chat still says it is being read")
        XCTAssertTrue(sendButton.isEnabled, "A chat read again still would not send")
        attach("kept-read-landed")

        // What goes now is built on the read, which has the laptop's message.
        sendButton.tap()
        XCTAssertNotNil(try waitForSent("POST /agent/chat"), "The chat did not send after its read")
    }

    private func launch() {
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path,
                                 "NUPHOS_PREVIEW_REQUESTS": sent.path,
                                 "NUPHOS_PREVIEW_LAUNCH_CACHE": run]
        app.launch()
        let tasks = app.tabBars.buttons["Tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 20), "Home never opened")
        tasks.tap()
    }

    private func open(_ title: String) {
        let row = app.staticTexts[title].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "\(title) is not in the list")
        row.tap()
    }

    /// Writes the fixture, changing how one request is answered from here on.
    private func serve(_ key: String? = nil, delayMs: Int? = nil,
                       body change: ((inout [String: Any]) -> Void)? = nil) throws {
        if let key, var entry = responses[key] as? [String: Any] {
            entry["delayMs"] = delayMs
            if let change, var body = entry["body"] as? [String: Any] {
                change(&body)
                entry["body"] = body
            }
            responses[key] = entry
        }
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
    }

    private func sentBody(_ request: String) throws -> [String: Any]? {
        let lines = (try? String(contentsOf: sent, encoding: .utf8))?.split(separator: "\n") ?? []
        for line in lines.reversed() {
            guard let json = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                  json["request"] as? String == request else { continue }
            return json["body"] as? [String: Any] ?? [:]
        }
        return nil
    }

    private func waitForSent(_ request: String) throws -> [String: Any]? {
        for _ in 0..<20 {
            if let body = try sentBody(request) { return body }
            usleep(500_000)
        }
        return nil
    }

    /// In the simulator's own appearance, which the run sets before the test.
    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
