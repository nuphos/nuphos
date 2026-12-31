import XCTest

/// A link to Computers & runtimes, or to one computer's screen, opens that page
/// whether it is tapped in a chat or handed over from outside. Offline fixture.
final class ComputerLinkUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let other = "64b5f1c2e4b0a1d2c3e4f5a7"
    private var app: XCUIApplication!

    override func setUp() { continueAfterFailure = false }

    func testAComputersLinkInAChatOpensComputers() throws {
        try launch(link: "https://nuphos.ai/teams/\(team)/agents")
        tapLink()
        XCTAssertTrue(app.staticTexts["Robin's Mac"].waitForExistence(timeout: 15), "Computers & runtimes did not open")
    }

    func testAScreenLinkInAChatOpensThatScreen() throws {
        try launch(link: "https://nuphos.ai/teams/\(team)/desktop/mac-mini")
        tapLink()
        expectScreen()
    }

    func testAScreenLinkOfAnotherTeamSwitchesToIt() throws {
        try launch(link: "https://nuphos.ai/teams/\(other)/desktop/mac-mini")
        tapLink()
        expectScreen()
    }

    func testAScreenLinkOfAnOfflineComputerStaysOnTheList() throws {
        try launch(link: "https://nuphos.ai/teams/\(team)/desktop/mac-mini", offline: true)
        tapLink()
        XCTAssertTrue(app.staticTexts["Robin's Mac"].waitForExistence(timeout: 15), "Computers & runtimes did not open")
        XCTAssertFalse(app.buttons["Close desktop"].waitForExistence(timeout: 5), "An offline computer opened a screen")
    }

    func testAHandedOverScreenLinkOpensFromAColdStart() throws {
        try launch(link: "https://nuphos.ai/teams/\(team)/agents")
        app.terminate()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.open(handOver("https://nuphos.ai/teams/\(team)/desktop/mac-mini"))
        expectScreen()
    }

    func testAHandedOverScreenLinkOpensOverProfile() throws {
        try launch(link: "https://nuphos.ai/teams/\(team)/agents", conversation: false)
        let profile = app.buttons["Account"].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30), "No Account button")
        profile.tap()
        XCTAssertTrue(app.buttons["team-current"].waitForExistence(timeout: 15), "Profile did not open")
        app.open(handOver("https://nuphos.ai/teams/\(team)/desktop/mac-mini"))
        expectScreen()
    }

    private func handOver(_ page: String) -> URL {
        var link = URLComponents(string: "nuphos://open")!
        link.queryItems = [URLQueryItem(name: "url", value: page)]
        return link.url!
    }

    private func expectScreen() {
        XCTAssertTrue(app.buttons["Close desktop"].waitForExistence(timeout: 15), "The computer's screen did not open")
    }

    private func tapLink() {
        let text = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "shows the computer.")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 30), "The message did not load")
        text.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 10)).tap()
    }

    private func read(_ name: String) throws -> [String: Any] {
        let file = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(name)")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    /// The channel fixture with one message linking to `link`, two teams, and the computers of both.
    private func launch(link: String, offline: Bool = false, conversation: Bool = true) throws {
        var responses = try read("channel-responses.json")
        let computers = try read("runtimes-desktop-responses.json")
        for id in [team, other] {
            responses["GET /teams/\(id)/agent-runtimes"] = computers["GET /teams/\(team)/agent-runtimes"]
            responses["GET /teams/\(id)/favorites"] = computers["GET /teams/\(team)/favorites"]
        }
        var devices = try XCTUnwrap(computers["GET /agent/devices"] as? [String: Any])
        if offline {
            var body = try XCTUnwrap(devices["body"] as? [String: Any])
            body["devices"] = try XCTUnwrap(body["devices"] as? [[String: Any]]).map { device in
                device.merging(["online": false]) { $1 }.filter { $0.key != "desktopRuntimeId" }
            }
            devices["body"] = body
        }
        responses["GET /agent/devices"] = devices
        responses["GET /teams"] = ["status": 200, "body": ["teams": [
            ["id": team, "name": "Preview workspace", "isOwner": true, "role": "ADMINISTRATOR"],
            ["id": other, "name": "Second workspace", "isOwner": true, "role": "ADMINISTRATOR"],
        ]]]
        let key = "GET /agent/conversations/chat-release"
        var entry = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(entry["body"] as? [String: Any])
        var message = try XCTUnwrap((body["messages"] as? [[String: Any]])?.first)
        message["id"] = "computer-link"
        message["parts"] = [["type": "text", "text": "[This link](\(link)) shows the computer."]]
        body["messages"] = [message]
        body["messageCount"] = 1
        body["timelineEvents"] = []
        entry["body"] = body
        responses[key] = entry
        let live = FileManager.default.temporaryDirectory.appending(path: "computer-links-\(UUID().uuidString).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + (conversation
            ? ["-page", "agent", "-open-links", "https://nuphos.ai/teams/\(team)/agent/chat-release"]
            : [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
    }
}
