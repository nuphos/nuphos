import XCTest

/// A signed-out runtime on a computer listed for the viewer, theirs or shared with them, signs in
/// from the phone, as a just-added one does and as Desktop does on any computer, not only on a Box
/// (#7535). One on a teammate's computer that is not shared with the viewer says to ask its owner.
/// A signed-in one says so, and signs in again only after asking, since that signs it out first.
/// Offline fixture.
final class RuntimeSignInOnComputerUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let ownWorkRuntimeId = "local_507f1f77bcf86cd799439011_mac-mini_antigravity_inst-3"
    private let ownRuntimeId = "local_507f1f77bcf86cd799439011_mac-mini_antigravity_inst-1"
    private let teammateRuntimeId = "local_507f1f77bcf86cd799439012_teammate-mac"
    private let unlistedRuntimeId = "local_507f1f77bcf86cd799439012_unlisted-mac"
    private let signedInRuntimeId = "local_507f1f77bcf86cd799439011_mac-mini_codex_inst-2"
    private var live: URL!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "runtime-sign-in-on-computer-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": ownWorkRuntimeId, "provider": "antigravity", "label": "Antigravity Work in Mac mini", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-mini", "deviceLabel": "Mac mini",
                       "agentLabel": "Antigravity Work", "instanceId": "inst-3", "online": true, "signedIn": false]],
            ["id": ownRuntimeId, "provider": "antigravity", "label": "Antigravity in Mac mini", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-mini", "deviceLabel": "Mac mini",
                       "agentLabel": "Antigravity", "instanceId": "inst-1", "online": true, "signedIn": false]],
            ["id": teammateRuntimeId, "provider": "claude-code", "label": "Claude Code in Robin's Mac", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439012", "deviceId": "teammate-mac", "deviceLabel": "Robin's Mac",
                       "online": true, "signedIn": false, "shared": ["level": "full"]]],
            // The device list does not have this computer: it is not shared with the viewer. Whether
            // this one is signed in is unknown, so it is listed.
            ["id": unlistedRuntimeId, "provider": "opencode", "label": "OpenCode in Studio Mac", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439012", "deviceId": "unlisted-mac", "deviceLabel": "Studio Mac",
                       "online": true, "signedIn": NSNull()]],
            ["id": signedInRuntimeId, "provider": "codex", "label": "Codex in Mac mini", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-mini", "deviceLabel": "Mac mini",
                       "instanceId": "inst-2", "online": true, "signedIn": true]],
        ]]]
        responses["GET /teams/\(teamId)/agent-runtimes/\(ownRuntimeId)/status"] = ["status": 409, "body": ["error": [
            "code": "runtime_login_required", "message": "Sign in to Antigravity on the computer running this agent before it can run conversations."]]]
        let login: [String: Any] = ["attemptId": "attempt-1", "state": "awaiting_authorization", "authorizationUrl": "https://accounts.google.com/o/oauth2/auth"]
        responses["POST /teams/\(teamId)/agent-runtimes/\(ownRuntimeId)/login"] = ["status": 202, "body": login]
        responses["GET /teams/\(teamId)/agent-runtimes/\(ownRuntimeId)/login"] = ["status": 200, "body": login]
        responses["GET /teams/\(teamId)/agent-runtimes/\(teammateRuntimeId)/status"] = ["status": 409, "body": ["error": [
            "code": "runtime_login_required", "message": "Sign in to Claude Code on the computer running this agent before it can run conversations."]]]
        responses["POST /teams/\(teamId)/agent-runtimes/\(teammateRuntimeId)/login"] = ["status": 202, "body": login]
        responses["GET /teams/\(teamId)/agent-runtimes/\(teammateRuntimeId)/login"] = ["status": 200, "body": login]
        let again: [String: Any] = ["attemptId": "attempt-2", "state": "awaiting_authorization", "authorizationUrl": "https://auth.openai.com/oauth/authorize"]
        responses["GET /teams/\(teamId)/agent-runtimes/\(signedInRuntimeId)/status"] = ["status": 200, "body": ["online": true]]
        responses["POST /teams/\(teamId)/agent-runtimes/\(signedInRuntimeId)/login"] = ["status": 202, "body": again]
        responses["GET /teams/\(teamId)/agent-runtimes/\(signedInRuntimeId)/login"] = ["status": 200, "body": again]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    /// No list shows a runtime its computer reports signed out: New runtime signs that one in, from
    /// the phone on a computer you manage (#5852).
    func testASignedOutRuntimeOnYourComputerIsNotListedAndSignsInFromNewRuntime() {
        for style in ["dark", "light"] {
            let app = launch(style: style)
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Codex")).firstMatch.waitForExistence(timeout: 30),
                          "The signed-in runtime is not listed")
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch.exists,
                           "The signed-out runtime is listed")
            attach(app, "signed-out-not-listed-\(style)")
            newRuntime(app, on: "mac-mini", provider: "antigravity", style: style)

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
    }

    /// Whoever a computer is shared with signs its runtime in (#7535).
    func testAComputerSharedWithYouSignsInFromThePhone() {
        for style in ["dark", "light"] {
            let app = launch(style: style)
            newRuntime(app, on: "teammate-mac", provider: "claude-code", style: style)

            let start = app.buttons["Sign In"]
            XCTAssertTrue(start.waitForExistence(timeout: 15), "A runtime on a computer shared with you offers no sign-in")
            XCTAssertFalse(app.staticTexts["Ask its owner to sign in"].exists, "A computer shared with you still asks its owner")
            attach(app, "shared-computer-sign-in")
            start.tap()
            let page = app.buttons["Open Sign-In Page"]
            let code = app.textFields["Authorization code"]
            XCTAssertTrue(page.waitForExistence(timeout: 15) || code.exists, "The sign-in did not start")
        }
    }

    func testAComputerNotSharedWithYouAsksItsOwner() {
        let app = launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "OpenCode")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The unlisted computer's runtime is not listed")
        row.swipeUp()
        row.tap()

        XCTAssertTrue(app.staticTexts["Ask its owner to sign in"].waitForExistence(timeout: 10),
                      "A computer not shared with you offers its sign-in")
        XCTAssertFalse(app.buttons["Sign In"].exists)
    }

    /// Signing in again signs the runtime out first, so a signed-in one opens on its status, and
    /// signs in again only after asking (#7530).
    func testASignedInRuntimeSaysSoAndAsksBeforeSigningInAgain() {
        let app = launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Codex")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The signed-in runtime is not listed")
        XCTAssertFalse(row.label.contains("Signed out"), "A signed-in runtime says it is signed out: \(row.label)")
        row.tap()

        XCTAssertTrue(app.staticTexts["Signed In"].waitForExistence(timeout: 15), "A signed-in runtime does not say so")
        XCTAssertFalse(app.buttons["Sign In"].exists, "A signed-in runtime offers to sign in")
        attach(app, "signed-in-status")

        let again = app.buttons["Sign In Again"].firstMatch
        XCTAssertTrue(again.exists, "A signed-in runtime cannot sign in again")
        again.tap()
        let alert = app.alerts["Sign in again?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "Signing in again does not ask first")
        attach(app, "sign-in-again-confirmation")
        alert.buttons["Cancel"].tap()
        XCTAssertFalse(app.buttons["Open Sign-In Page"].waitForExistence(timeout: 3), "Cancelling still signed in again")
        XCTAssertTrue(app.staticTexts["Signed In"].exists)

        again.tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        alert.buttons["Sign In Again"].tap()
        XCTAssertTrue(app.buttons["Open Sign-In Page"].waitForExistence(timeout: 15), "Confirming did not sign in again")
        attach(app, "sign-in-again-started")
    }

    // MARK: - Helpers

    private func launch(style: String = "light") -> XCUIApplication {
        let app = XCUIApplication()
        // The app's own theme setting: the CI simulator ignores a system appearance change.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes", "-appTheme", style]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    /// New runtime offers a signed-out runtime its sign-in instead of adding another.
    private func newRuntime(_ app: XCUIApplication, on device: String, provider: String, style: String) {
        let actions = app.buttons["actions-device:\(device)"]
        XCTAssertTrue(actions.waitForExistence(timeout: 30), "\(device) has no menu")
        actions.tap()
        let add = app.buttons["new-runtime-device:\(device)"]
        XCTAssertTrue(add.waitForExistence(timeout: 15), "\(device) offers no New runtime")
        add.tap()
        let choices = app.buttons.matching(identifier: "provider-\(provider)")
        // A tap that lands while the menu is still opening can be dropped, leaving the menu up.
        if !choices.firstMatch.waitForExistence(timeout: 5), add.exists { add.tap() }
        XCTAssertTrue(choices.firstMatch.waitForExistence(timeout: 15), "New runtime does not offer \(provider)")
        attach(app, "new-runtime-\(device)-\(style)")
        // The Mac mini has two signed-out Antigravity accounts, each offered: the last is ownRuntimeId.
        choices.element(boundBy: choices.count - 1).tap()
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
