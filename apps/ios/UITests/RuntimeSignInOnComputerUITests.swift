import XCTest

/// A signed-out runtime on a computer the viewer manages signs in from the phone, as a
/// just-added one does and as Desktop does on any computer, not only on a Box. A teammate's
/// computer the viewer only uses still says to ask its owner. Offline fixture.
final class RuntimeSignInOnComputerUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let ownRuntimeId = "local_507f1f77bcf86cd799439011_mac-mini_antigravity_inst-1"
    private let teammateRuntimeId = "local_507f1f77bcf86cd799439012_teammate-mac"
    private var live: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "runtime-sign-in-on-computer-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": ownRuntimeId, "provider": "antigravity", "label": "Antigravity in Mac mini", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-mini", "deviceLabel": "Mac mini",
                       "instanceId": "inst-1", "online": true, "signedIn": false]],
            ["id": teammateRuntimeId, "provider": "claude-code", "label": "Claude Code in Robin's Mac", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439012", "deviceId": "teammate-mac", "deviceLabel": "Robin's Mac",
                       "online": true, "signedIn": false, "shared": ["level": "full"]]],
        ]]]
        responses["GET /teams/\(teamId)/agent-runtimes/\(ownRuntimeId)/status"] = ["status": 409, "body": ["error": [
            "code": "runtime_login_required", "message": "Sign in to Antigravity on the computer running this agent before it can run conversations."]]]
        let login: [String: Any] = ["attemptId": "attempt-1", "state": "awaiting_authorization", "authorizationUrl": "https://accounts.google.com/o/oauth2/auth"]
        responses["POST /teams/\(teamId)/agent-runtimes/\(ownRuntimeId)/login"] = ["status": 202, "body": login]
        responses["GET /teams/\(teamId)/agent-runtimes/\(ownRuntimeId)/login"] = ["status": 200, "body": login]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testASignedOutRuntimeOnYourComputerSignsInFromThePhone() {
        let app = launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The signed-out runtime is not listed")
        row.tap()

        let start = app.buttons["Sign In"]
        XCTAssertTrue(start.waitForExistence(timeout: 15),
                      "A runtime on a computer you manage only says to sign it in on that computer")
        attach(app, "own-computer-sign-in")
        start.tap()
        let page = app.buttons["Open Sign-In Page"]
        let code = app.textFields["Authorization code"]
        XCTAssertTrue(page.waitForExistence(timeout: 15) || code.exists, "The sign-in did not start")
        attach(app, "own-computer-sign-in-started")
    }

    /// The row says only that it is signed out, as Desktop's does: where it signs in is the
    /// page it opens, from the phone on a computer you manage (#5852).
    func testASignedOutRowDoesNotSendYouToTheComputer() {
        let app = launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The signed-out runtime is not listed")
        XCTAssertTrue(row.label.contains("Signed out"), "The row does not say it is signed out: \(row.label)")
        XCTAssertFalse(row.label.contains("on that computer"), "The row says to sign in on that computer: \(row.label)")
        attach(app, "signed-out-row")
    }

    func testATeammatesComputerStillAsksItsOwner() {
        let app = launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The teammate's runtime is not listed")
        row.tap()

        XCTAssertTrue(app.staticTexts["Ask its owner to sign in"].waitForExistence(timeout: 10),
                      "A computer you only use offers its sign-in")
        XCTAssertFalse(app.buttons["Sign In"].exists)
    }

    // MARK: - Helpers

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
