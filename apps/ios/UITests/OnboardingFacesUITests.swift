import XCTest

/// The signed-in tour's claim page offers only the faces the workspace can pick (`GET /agent/bot-faces`),
/// and a face that can't be offered or is refused never keeps the first Bot from opening.
final class OnboardingFacesUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private static let device = "11111111-1111-4111-8111-111111111111"
    private var live: URL!
    private var requests: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let folder = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures")
        let run = UUID().uuidString
        live = folder.appending(path: "onboarding-faces-\(run).json")
        requests = folder.appending(path: "onboarding-faces-\(run).jsonl")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: requests)
    }

    func testOffersOnlyTheFacesTheWorkspaceCanPick() throws {
        let app = try claim(faces: ["status": 200, "body": ["faces": ["07-ada", "08-socrates"]]])
        let ada = app.buttons["Ada"], socrates = app.buttons["Socrates"]
        XCTAssertTrue(ada.exists && socrates.exists, "A face the workspace can pick is not offered")
        XCTAssertFalse(app.buttons["Vermeer Girl"].exists, "A face the workspace cannot pick is offered")
        XCTAssertTrue(ada.isSelected || socrates.isSelected, "The face drawn is not one the workspace can pick")
        capture("Faces the workspace can pick")
        let face = ada.isSelected ? "07-ada" : "08-socrates"
        create(app)
        XCTAssertEqual(try facesSent(), [face])
    }

    func testARefusedFaceStillOpensTheFirstBot() throws {
        let app = try claim(faces: ["status": 200, "body": ["faces": ["07-ada"]]],
                            avatar: ["status": 400, "body": ["error": ["message": "That avatar is not available"]]])
        create(app)
        XCTAssertEqual(try facesSent().count, 1)
    }

    func testAnUnreadListOffersAndSendsNoFace() throws {
        let app = try claim(faces: ["status": 500, "body": ["error": ["message": "unavailable"]]])
        XCTAssertFalse(app.buttons["Vermeer Girl"].exists, "A face is offered though the list could not be read")
        capture("No faces when the list cannot be read")
        create(app)
        XCTAssertEqual(try facesSent(), [])
    }

    // MARK: Helpers

    /// A new account on the claim page, its free computer already running, waited on until it is ready.
    private func claim(faces: [String: Any], avatar: [String: Any] = ["status": 200, "body": [:]]) throws -> XCUIApplication {
        let ok = { (body: [String: Any]) -> [String: Any] in ["status": 200, "body": body] }
        let batch = ok(["id": "batch-1", "items": [[
            "key": "nuphos-guide", "sessionId": "bot-1", "state": "applied", "privateChatId": "chat-1",
        ]]])
        let runtime = { (id: String, provider: String, label: String) -> [String: Any] in [
            "id": id, "provider": provider, "label": label, "status": "active", "kind": "local",
            "local": ["ownerUserId": "user-1", "deviceId": Self.device, "deviceLabel": "Computer 1", "signedIn": true],
        ] }
        let responses: [String: Any] = [
            "GET /teams": ok(["teams": []]),
            "GET /invitations": ok(["invitations": []]),
            "POST /teams": ok(["team": ["id": Self.team, "name": "My workspace", "isOwner": true, "role": "ADMINISTRATOR"]]),
            "GET /agent/devices": ok(["devices": [["deviceId": Self.device, "label": "Computer 1", "online": true, "box": ["state": "running"]]]]),
            "GET /teams/\(Self.team)/agent-runtimes": ok(["runtimes": [
                runtime("runtime-1", "opencode", "OpenCode"),
                runtime("runtime-2", "claude-code", "Claude Code"),
            ]]),
            "GET /agent/bot-faces": faces,
            "POST /agent/bot-imports/preview": batch,
            "PATCH /agent/conversations/bot-1/title": ok([:]),
            "PATCH /agent/conversations/bot-1/avatar": avatar,
        ]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)

        let app = XCUIApplication()
        // The account starts as new each time, though an earlier test may have finished its onboarding.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-mobileOnboarding.settled", "()", "-cloudTourClaimed", "YES",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": requests.path,
                                 "NUPHOS_ONBOARDING_ANY_SERVER": "1"]
        app.launch()
        let status = app.descendants(matching: .any)["onboarding.claim.status"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 20), "the claim page did not open")
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Ready", timeout: 40), "the free computer never became ready")
        return app
    }

    /// Continues past the AI subscription, already connected, then names the Bot and creates it: the tour
    /// closes once its chat opens, and stays with an error if it fails.
    private func create(_ app: XCUIApplication) {
        app.buttons["Continue"].firstMatch.tap()
        let connected = app.buttons["connect-ai.continue"]
        XCTAssertTrue(connected.waitForExistence(timeout: 10), "the AI subscription step did not open")
        XCTAssertTrue(connected.wait(for: \.isEnabled, toEqual: true, timeout: 10), "the connected subscription was not found")
        connected.tap()
        XCTAssertTrue(app.staticTexts["Next, give your first Bot a name."].waitForExistence(timeout: 10), "the first Bot step did not open")
        app.buttons["Continue"].firstMatch.tap()
        let create = app.buttons["Create"].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 10))
        capture("Naming the first Bot")
        create.tap()
        let opened = app.descendants(matching: .any)["onboarding.tour"].firstMatch.waitForNonExistence(timeout: 15)
        capture(opened ? "First Bot opened" : "First Bot not opened")
        let refused = app.staticTexts["That avatar is not available"].exists
        XCTAssertTrue(opened, "The first Bot did not open\(refused ? ": That avatar is not available" : "")")
    }

    /// The faces the app asked the backend to give the Bot, in order.
    private func facesSent() throws -> [String] {
        let log = (try? String(contentsOf: requests, encoding: .utf8)) ?? ""
        return try log.split(separator: "\n").compactMap { line in
            let entry = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
            guard entry?["request"] as? String == "PATCH /agent/conversations/bot-1/avatar" else { return nil }
            return (entry?["body"] as? [String: Any])?["avatar"] as? String
        }
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
