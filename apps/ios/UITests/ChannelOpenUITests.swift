import XCTest

/// A chat opened again after a post came in while it was closed. Offline chats fixture,
/// no backend; the transport reads the fixture on every request, so the test rewrites it.
/// It sees the post show, not whether it animated in: tests/ChannelOpenTests.swift covers that.
final class ChannelOpenUITests: XCTestCase {
    private let fixture = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "tests/fixtures/channel-responses.json")
    private lazy var live = fixture.deletingLastPathComponent().appending(path: "channel-open-live-\(UUID().uuidString).json")
    private let detail = "GET /agent/conversations/chat-release"
    private let app = XCUIApplication()
    private var cells: XCUIElementQuery { app.collectionViews["chat.transcript"].cells }

    override func setUp() { continueAfterFailure = false }
    override func tearDown() { try? FileManager.default.removeItem(at: live) }

    func testAPostFromWhileClosedIsThereWhenTheChatOpens() throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 10), "The chat did not load")
        app.navigationBars.buttons["BackButton"].tap()

        // A post lands while the chat is closed; its next read is slow.
        var entry = try XCTUnwrap(responses[detail] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        body["messages"] = (body["messages"] as? [Any] ?? []) + [[
            "id": "m8", "role": "user", "parts": [["type": "text", "text": "Posted while you were away"]],
            "metadata": ["version": 1, "sender": ["type": "user", "id": "507f1f77bcf86cd799439012", "displayName": "Diana Prince"],
                         "sentAt": "2026-11-03T09:45:00.000Z"],
            "createdAt": "2026-11-03T09:45:00.000Z",
        ]]
        body["messageCount"] = 8
        body["activitySeq"] = 8
        entry["body"] = body
        entry["delayMs"] = 2000
        responses[detail] = entry
        try JSONSerialization.data(withJSONObject: responses).write(to: live)

        open()
        XCTAssertTrue(cells.firstMatch.waitForExistence(timeout: 5), "The chat did not open on what it had")
        attach("opened")
        let post = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Posted while you were away")).firstMatch
        XCTAssertTrue(post.waitForExistence(timeout: 10), "The post made while the chat was closed never showed")
        attach("caught-up")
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
