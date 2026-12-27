import XCTest

/// A chat whose list preview shows a post made while it was closed opens with that post
/// already there: the list shows the preview once the chat has been read (#5791). Offline chats fixture, no backend; the transport reads the
/// fixture on every request, so the test rewrites it.
final class ChannelListCatchUpUITests: XCTestCase {
    private let fixture = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "tests/fixtures/channel-responses.json")
    private lazy var live = fixture.deletingLastPathComponent().appending(path: "channel-catch-up-live-\(UUID().uuidString).json")
    private let list = "GET /agent/conversations?kind=channel"
    private let detail = "GET /agent/conversations/chat-release"
    private let text = "Posted while you were away"
    private let readAgain = "The list was read again"
    private let app = XCUIApplication()
    private var cells: XCUIElementQuery { app.collectionViews["chat.transcript"].cells }

    override func setUp() { continueAfterFailure = false }
    override func tearDown() { try? FileManager.default.removeItem(at: live) }

    /// On a slow network the read takes a while: a chat tapped as soon as its preview shows still has the post.
    func testThePreviewWaitsForTheReadThatBringsItsPost() throws {
        _ = try leaveAndPostWhileAway(readMs: 8000)
        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 5), "The chat did not open")
        XCTAssertTrue(post.waitForExistence(timeout: 2), "The list showed the preview before the chat had the post")
        attach("opened")
    }

    func testAPostThePreviewShowsIsThereTheMomentTheChatOpens() throws {
        try run(chatReadIsSlowFromTheList: false)
    }

    /// The list read starts a read of the chat that takes 10 s, and the chat opens a few seconds
    /// into it: the post is there when that read lands, not after a new 10 s read made at the tap.
    func testAReadAlreadyOnItsWayIsNotStartedOverWhenTheChatOpens() throws {
        try run(chatReadIsSlowFromTheList: true)
    }

    /// Opens the chat once, leaves it, and has a post land while it is closed; the list's next read
    /// starts a read of the chat that takes `readMs`, and shows the preview when that lands.
    private func leaveAndPostWhileAway(readMs: Int, awaitPreview: Bool = true) throws -> [String: Any] {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 10), "The chat did not load")
        app.navigationBars.buttons["BackButton"].tap()

        // A post lands while the chat is closed, and the list's next read shows its preview.
        try change(detail, in: &responses) { body in
            body["messages"] = (body["messages"] as? [Any] ?? []) + [[
                "id": "m8", "role": "user", "parts": [["type": "text", "text": self.text]],
                "metadata": ["version": 1, "sender": ["type": "user", "id": "507f1f77bcf86cd799439012", "displayName": "Diana Prince"],
                             "sentAt": "2026-11-03T09:45:00.000Z"],
                "createdAt": "2026-11-03T09:45:00.000Z",
            ]]
            body["messageCount"] = 8
            body["activitySeq"] = 8
        }
        try change(list, in: &responses) { body in
            body["conversations"] = (body["conversations"] as? [[String: Any]] ?? []).map { row in
                var row = row
                // Only marks the other chats, to show the list has been read again.
                guard row["sessionId"] as? String == "chat-release" else {
                    row["lastMessage"] = ["text": self.readAgain, "from": "Diana Prince"]
                    return row
                }
                row["messageCount"] = 8
                row["activitySeq"] = 8
                row["lastActiveAt"] = "2026-11-03T09:45:00Z"
                row["lastMessage"] = ["text": self.text, "from": "Diana Prince"]
                return row
            }
        }
        if readMs > 0 { try delayDetail(readMs, in: &responses) }
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        if awaitPreview {
            XCTAssertTrue(label(text).waitForExistence(timeout: 15), "The list never showed the new post's preview")
            attach("preview")
        } else {
            // The list has been read again, which starts the chat read; its own preview still waits.
            XCTAssertTrue(label(readAgain).waitForExistence(timeout: 15), "The list was not read again")
        }
        return responses
    }

    /// The read the list started, which holds only the first post, lands after a newer post was
    /// already read: it must not take that post away.
    func testAnOlderReadOnItsWayDoesNotCoverANewerPost() throws {
        var responses = try leaveAndPostWhileAway(readMs: 12000, awaitPreview: false)
        try change(detail, in: &responses) { body in
            body["messages"] = (body["messages"] as? [Any] ?? []) + [[
                "id": "m9", "role": "user", "parts": [["type": "text", "text": "Newer post"]],
                "metadata": ["version": 1, "sender": ["type": "user", "id": "507f1f77bcf86cd799439012", "displayName": "Diana Prince"],
                             "sentAt": "2026-11-03T09:46:00.000Z"],
                "createdAt": "2026-11-03T09:46:00.000Z",
            ]]
            body["messageCount"] = 9
            body["activitySeq"] = 9
        }
        try delayDetail(0, in: &responses)
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        open()
        let newer = app.collectionViews["chat.transcript"].descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Newer post")).firstMatch
        XCTAssertTrue(newer.waitForExistence(timeout: 25), "The newer post never showed")
        for _ in 0..<14 {
            usleep(500_000)
            XCTAssertTrue(newer.exists, "The older read that landed late took the newer post away")
        }
        attach("opened")
    }

    private func run(chatReadIsSlowFromTheList slowFromList: Bool) throws {
        var responses = try leaveAndPostWhileAway(readMs: slowFromList ? 10000 : 0, awaitPreview: !slowFromList)
        if slowFromList {
            open()
            XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 5), "The chat did not open on what it had")
            XCTAssertTrue(post.waitForExistence(timeout: 8), "The chat started its read over instead of waiting for the one on its way")
            attach("opened")
            return
        }
        // From here a read of the chat takes 8 s: one made when it opens would be too late.
        sleep(2)
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        try delayDetail(8000, in: &responses)
        try JSONSerialization.data(withJSONObject: responses).write(to: live)

        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 5), "The chat did not open on what it had")
        XCTAssertTrue(post.waitForExistence(timeout: 2), "The chat opened without the post its preview showed")
        attach("opened")
    }

    private var post: XCUIElement {
        app.collectionViews["chat.transcript"].descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func delayDetail(_ ms: Int, in responses: inout [String: Any]) throws {
        var entry = try XCTUnwrap(responses[detail] as? [String: Any])
        entry["delayMs"] = ms
        responses[detail] = entry
    }

    /// Rewrites how one request is answered from here on.
    private func change(_ key: String, in responses: inout [String: Any], _ edit: (inout [String: Any]) -> Void) throws {
        var entry = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        edit(&body)
        entry["body"] = body
        responses[key] = entry
    }

    private func label(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func open() {
        let row = app.staticTexts["release-planning"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "release-planning is not in the list")
        row.tap()
    }

    private func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
