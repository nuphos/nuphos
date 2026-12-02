import XCTest

/// A chat opens on the transcript kept on the device, but a send must not be built on that
/// copy (#5645). Here another device added two messages after this one kept its copy; a send
/// made before the reread lands would tell the server to keep only the kept messages and
/// replace the rest, dropping the other device's. Offline fixtures, no backend.
final class ChatKeptCopyUITests: XCTestCase {
    private let fixtures = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "tests/fixtures")
    private lazy var live = fixtures.appending(path: "kept-copy-live-\(UUID().uuidString).json")
    private lazy var requests = FileManager.default.temporaryDirectory.appending(path: "kept-copy-\(UUID().uuidString).jsonl")
    private let run = UUID().uuidString
    private let app = XCUIApplication()
    private var cells: XCUIElementQuery { app.collectionViews["chat.transcript"].cells }
    private let detail = "GET /agent/conversations/push-a"

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: requests)
    }

    func testASendWaitsForTheLatestTranscript() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "push-responses.json"))) as? [String: Any])
        responses["GET /agent/conversations?kind=channel"] = ["status": 200, "body": ["conversations": [Any]()]]
        responses["POST /agent/chat"] = ["status": 200, "body": [:], "delayMs": 30000,
                                         "headers": ["Content-Type": "text/event-stream"]]
        try launch(responses)
        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 10), "The task did not load")
        app.terminate()

        // Another device added a turn since; this device reads it slowly.
        var entry = try XCTUnwrap(responses[detail] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        body["messages"] = try XCTUnwrap(body["messages"] as? [Any]) + [
            ["id": "user-other-device", "role": "user", "parts": [["type": "text", "text": "Sent from another device"]]],
            ["id": "assistant-other-device", "role": "assistant", "parts": [["type": "text", "text": "Answer to the other device"]]],
        ]
        body["messageCount"] = 4
        entry["body"] = body
        entry["delayMs"] = 12000
        responses[detail] = entry
        try launch(responses)
        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 5), "The kept copy did not paint")
        attach("kept-copy")

        let composer = app.textViews.firstMatch
        composer.tap()
        if app.buttons["Continue"].waitForExistence(timeout: 2) { app.buttons["Continue"].tap() }
        composer.typeText("Sent on the kept copy")
        let send = app.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "No Send button")
        let enabled = NSPredicate(format: "isEnabled == true")
        wait(for: [XCTNSPredicateExpectation(predicate: enabled, object: send)], timeout: 20)
        send.tap()
        attach("sent")

        let chat = try XCTUnwrap(posted(within: 20), "The send never reached the server")
        let base = (chat["baseIndex"] as? Int) ?? 0
        let sent = (chat["messages"] as? [[String: Any]])?.compactMap { $0["id"] as? String } ?? []
        // The server has four messages; a base under four replaces the other device's turn.
        XCTAssertGreaterThanOrEqual(base, 4, "The send was built on the kept copy: baseIndex \(base), messages \(sent)")
        attach("after-reread")
    }

    private func launch(_ responses: [String: Any]) throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_LAUNCH_CACHE": run,
                                 "NUPHOS_PREVIEW_REQUESTS": requests.path]
        app.launch()
        let tasks = app.tabBars.buttons["Tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 15))
        tasks.tap()
    }

    private func open() {
        let row = app.staticTexts["Preview push-a"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "Preview push-a is not in the list")
        row.tap()
    }

    /// The first `POST /agent/chat` body the app sent.
    private func posted(within seconds: Int) -> [String: Any]? {
        for _ in 0..<seconds {
            let lines = (try? String(contentsOf: requests, encoding: .utf8))?.split(separator: "\n") ?? []
            for line in lines {
                guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                      object["request"] as? String == "POST /agent/chat" else { continue }
                return object["body"] as? [String: Any]
            }
            sleep(1)
        }
        return nil
    }

    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
