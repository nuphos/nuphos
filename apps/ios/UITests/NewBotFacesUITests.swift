import XCTest

/// New Bot offers only the faces the team can pick (`GET /agent/bot-faces`), and the one it
/// starts on is among them (#7658).
final class NewBotFacesUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private var live: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "new-bot-faces-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /teams/\(Self.team)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [[
            "id": "11111111-1111-4111-8111-111111111111", "provider": "claude-code", "label": "Preview Claude",
            "status": "active", "kind": "managed",
        ]]]]
        responses["GET /agent/conversations?bots=true"] = ["status": 200, "body": ["conversations": [], "nextCursor": NSNull(), "hasMore": false]]
        responses["GET /agent/bot-faces"] = ["status": 200, "body": ["faces": ["07-ada", "08-socrates"]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testNewBotOffersOnlyTheFacesTheTeamCanPick() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let create = app.buttons["Create"].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 10))
        create.tap()
        let plus = app.buttons["New Bot"].firstMatch
        XCTAssertTrue(plus.waitForExistence(timeout: 5))
        XCTAssertTrue(plus.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        plus.tap()
        XCTAssertTrue(app.navigationBars["New Bot"].waitForExistence(timeout: 5))
        let ada = app.buttons["07-ada"], socrates = app.buttons["08-socrates"]
        XCTAssertTrue(ada.waitForExistence(timeout: 5))
        XCTAssertTrue(socrates.exists)
        XCTAssertFalse(app.buttons["02-leonardo"].exists, "A face the team cannot pick is offered")
        XCTAssertFalse(app.buttons["01-vermeer-girl"].exists, "A face the team cannot pick is offered")
        XCTAssertTrue(ada.isSelected || socrates.isSelected, "The starting face is not one the team can pick")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "new-bot-faces"
        shot.lifetime = .keepAlways
        add(shot)
    }
}
