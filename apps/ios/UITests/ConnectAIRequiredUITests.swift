import XCTest

/// Connecting an AI subscription after claiming the cloud computer is required (#7651): while nothing is
/// connected, only the free OpenCode button leaves the step (#8508), and Continue opens naming only once an
/// account is connected.
/// Each test attaches its screens, so the evidence for a head comes from here.
final class ConnectAIRequiredUITests: XCTestCase {

    // MARK: Tests

    /// Nothing connected: Continue is disabled, there is no Connect later, no Back, and a swipe back or a
    /// tap on the disabled Continue stays on the step. The sheets that help someone with no subscription
    /// open and close without leaving it.
    func testNothingConnectedHasNoWayOut() throws {
        let app = try launchTour(connected: [])
        let header = try reachConnectAI(app)
        shot("zero-1-list")

        let next = app.buttons["connect-ai.continue"]
        XCTAssertTrue(next.exists, "No Continue under the list")
        XCTAssertFalse(next.isEnabled, "Continue is enabled with nothing connected")
        assertNoSkip(app)
        assertNoWayBack(app, header)
        next.tap()   // A disabled Continue does nothing.
        sleep(1)
        XCTAssertTrue(header.exists, "A tap on the disabled Continue left the step")
        assertNotNaming(app)

        // The listed providers, in order.
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'connect-ai.' AND NOT identifier IN {'connect-ai.continue', 'connect-ai.none'}"))
        XCTAssertEqual((0..<rows.count).map { rows.element(boundBy: $0).identifier },
                       ["claude-code", "codex", "grok", "antigravity", "codebuddy"].map { "connect-ai.\($0)" })

        app.buttons["connect-ai.none"].tap()
        XCTAssertTrue(app.navigationBars["AI subscriptions"].waitForExistence(timeout: 10), "No sheet for someone without a subscription")
        shot("zero-2-no-subscription")
        close(app)
        XCTAssertTrue(header.exists, "Closing the sheet left the step")

        app.buttons["connect-ai.codex"].tap()
        sleep(2)
        shot("zero-3-codex-guide")
        let turnedOn = app.buttons["I’ve turned it on"].firstMatch
        if turnedOn.exists { turnedOn.tap(); sleep(2); shot("zero-4-codex-signin") }
        close(app)
        XCTAssertTrue(header.exists, "Closing the sign-in left the step")
        XCTAssertFalse(app.buttons["connect-ai.continue"].isEnabled, "Continue is enabled after closing a sign-in that did not finish")
        assertNoSkip(app)
        assertNotNaming(app)
        app.terminate()
    }

    /// Antigravity signs in from the step: the sign-in first asks how, as the runtime does
    /// (antigravity-login.mjs), a Google account then asks for the code Google shows, and closing it returns
    /// to the list.
    func testAntigravityAsksForTheCodeGoogleShows() throws {
        var responses = Fixture.make(connected: [], boxState: "running")
        let id = "local_\(Fixture.owner)_box1_antigravity"
        let path = "/teams/\(Fixture.team)/agent-runtimes/\(id)"
        let method: [String: Any] = [
            "attemptId": "attempt-antigravity", "state": "awaiting_authorization",
            "step": ["kind": "choose", "message": "How should Antigravity sign in?", "options": [
                ["value": "google", "label": "Google account", "hint": "Sign in with your Google account"],
                ["value": "gemini", "label": "Gemini API key", "hint": "Or a gateway that serves Gemini"],
                ["value": "google-cloud", "label": "Google Cloud", "hint": "A project with Application Default Credentials"],
            ]] as [String: Any],
        ]
        let code: [String: Any] = [
            "attemptId": "attempt-antigravity", "state": "awaiting_authorization",
            "authorizationUrl": "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
        ]
        responses["POST /agent/devices/box1/agents"] = ["status": 201, "body": ["provider": "antigravity", "label": "Antigravity", "runtimeId": id]]
        responses["GET \(path)/status"] = ["status": 200, "body": ["online": true]]
        responses["POST \(path)/login"] = ["status": 202, "body": method]
        responses["GET \(path)/login"] = ["status": 200, "body": method]
        responses["POST \(path)/login/code"] = ["status": 200, "body": code]
        let file = FileManager.default.temporaryDirectory.appending(path: "connect-ai-antigravity.json")
        let app = launch(responses, args: ["-cloud-tour", "-cloudTourPage", "4"], file: file)
        let header = try reachConnectAI(app)

        app.buttons["connect-ai.antigravity"].tap()
        let start = app.buttons["Sign In"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 60), "Antigravity did not reach its sign-in")
        shot("antigravity-1-signin")
        start.tap()

        // A choice is one button whose label is the option followed by its hint.
        func choice(_ label: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        }
        let google = choice("Google account")
        XCTAssertTrue(google.waitForExistence(timeout: 20), "The sheet does not ask how to sign in")
        XCTAssertTrue(choice("Gemini API key").exists && choice("Google Cloud").exists, "A sign-in method is missing")
        XCTAssertFalse(app.staticTexts["Authorization Code"].exists, "The code is asked for before a method is chosen")
        shot("antigravity-2-method")
        google.tap()
        // The runtime has taken the answer, so the app's polling now reads the code step too.
        responses["GET \(path)/login"] = ["status": 200, "body": code]
        try JSONSerialization.data(withJSONObject: responses).write(to: file, options: .atomic)
        XCTAssertTrue(app.staticTexts["Authorization Code"].firstMatch.waitForExistence(timeout: 20), "The sheet does not ask for the code")
        sleep(3)   // Past a poll, so the step shown is the one that stays.
        XCTAssertTrue(app.staticTexts["Authorization Code"].firstMatch.exists, "The code step did not stay")
        shot("antigravity-3-code")
        close(app)
        XCTAssertTrue(header.waitForExistence(timeout: 10), "Closing the sign-in left the step")
        XCTAssertFalse(app.buttons["connect-ai.continue"].isEnabled, "Continue is enabled after a sign-in that did not finish")
        app.terminate()
    }

    /// One account connected: Continue opens, and it is the only way on, straight to naming.
    func testContinueOpensNamingOnlyOnceConnected() throws {
        let app = try launchTour(connected: ["claude-code"])
        let header = try reachConnectAI(app)
        XCTAssertTrue(app.descendants(matching: .any)["connect-ai.claude-code.connected"].firstMatch.waitForExistence(timeout: 10), "Claude Code is not marked Connected")
        shot("one-1-list")
        let next = app.buttons["connect-ai.continue"]
        XCTAssertTrue(next.isEnabled, "Continue is disabled with an account connected")
        assertNoSkip(app)
        assertNoWayBack(app, header)

        next.tap()
        XCTAssertTrue(header.waitForNonExistence(timeout: 10), "Continue did not leave the step")
        let naming = app.staticTexts["Name your first Bot"].firstMatch
        XCTAssertTrue(naming.waitForExistence(timeout: 10), "Continue did not open naming")
        sleep(1)
        shot("one-2-naming")
        assertNoWayBack(app, naming)
        app.terminate()
    }

    /// Someone with no subscription starts on the computer's free OpenCode: from the sheet straight to naming (#8508).
    func testFreeOpenCodeOpensNamingWithNoSubscription() throws {
        let app = try launchTour(connected: [])
        let header = try reachConnectAI(app)
        app.buttons["connect-ai.none"].tap()
        let free = app.buttons["connect-ai.free"]
        XCTAssertTrue(free.waitForExistence(timeout: 10), "No free OpenCode button on the sheet")
        shot("free-1-no-subscription")
        free.tap()
        XCTAssertTrue(header.waitForNonExistence(timeout: 10), "The free button did not leave the step")
        let naming = app.staticTexts["Name your first Bot"].firstMatch
        XCTAssertTrue(naming.waitForExistence(timeout: 10), "The free button did not open naming")
        assertNoWayBack(app, naming)
        sleep(1)
        shot("free-2-naming")
        app.terminate()
    }

    /// A computer that is not running, and a list that did not load, offer Try again and nothing else, so
    /// the step can be retried and never dead-ends or lets the person past it.
    func testBlockedAndLoadFailedOfferOnlyTryAgain() throws {
        for (name, marker, fixture) in [("blocked", "connect-ai.blocked", Fixture.blocked), ("failed", "connect-ai.load-failed", Fixture.failed)] {
            let app = launch(fixture, args: ["-connect-ai-direct"])
            XCTAssertTrue(app.staticTexts[marker].waitForExistence(timeout: 20), "No \(marker) state")
            XCTAssertTrue(app.buttons["Try again"].exists, "\(name) has no Try again")
            assertNoSkip(app)
            XCTAssertFalse(app.buttons["connect-ai.continue"].exists, "\(name) offers Continue")
            // Try again reloads and lands in the same state, still with no way past.
            app.buttons["Try again"].tap()
            XCTAssertTrue(app.staticTexts[marker].waitForExistence(timeout: 20), "\(name) did not stay blocked after Try again")
            assertNoSkip(app)
            sleep(1)
            shot(name)
            app.terminate()
        }
    }

    // MARK: Checks

    private func assertNoSkip(_ app: XCUIApplication) {
        for label in ["Connect later", "Skip", "Later", "Not now"] {
            XCTAssertFalse(app.buttons[label].exists, "\(label) is offered on the step")
        }
        XCTAssertFalse(app.buttons["connect-ai.later"].exists, "The skip button is back")
    }

    /// No Back button, and the edge swipe does not pop the page.
    private func assertNoWayBack(_ app: XCUIApplication, _ header: XCUIElement) {
        let back = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'back' OR identifier CONTAINS[c] 'back'")).firstMatch
        XCTAssertFalse(back.exists, "A Back button is shown")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
            .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        sleep(1)
        XCTAssertTrue(header.exists, "The edge swipe left the page")
    }

    /// Naming is not reached: its Create button and its title are not there.
    private func assertNotNaming(_ app: XCUIApplication) {
        XCTAssertFalse(app.buttons["Create"].exists, "The naming page is open")
        XCTAssertFalse(app.staticTexts["Name your first Bot"].exists, "The naming page is open")
    }

    // MARK: Launch

    private func launchTour(connected: [String]) throws -> XCUIApplication {
        launch(Fixture.make(connected: connected, boxState: "running"), args: ["-cloud-tour", "-cloudTourPage", "4"])
    }

    /// From the claim, the tour's last page, to the Connect AI page.
    private func reachConnectAI(_ app: XCUIApplication) throws -> XCUIElement {
        let claim = app.buttons["Claim my computer"]
        XCTAssertTrue(claim.waitForExistence(timeout: 20), "No claim button")
        sleep(1)
        claim.tap()
        let ready = app.buttons["Continue"].firstMatch
        XCTAssertTrue(ready.waitForExistence(timeout: 90), "The claim never became ready")
        sleep(2)
        ready.tap()
        let header = app.staticTexts["Connect an AI subscription"].firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 20), "The Connect AI page did not open")
        sleep(2)
        return header
    }

    private func launch(_ responses: [String: Any], args: [String],
                        file: URL = FileManager.default.temporaryDirectory.appending(path: "connect-ai-required-\(UUID().uuidString).json")) -> XCUIApplication {
        continueAfterFailure = true
        try? JSONSerialization.data(withJSONObject: responses).write(to: file)
        let app = XCUIApplication()
        app.launchArguments = args
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": file.path]
        app.launch()
        return app
    }

    private func close(_ app: XCUIApplication) {
        // The sign-in sheet's X reads Cancel, the help sheets' reads Close.
        let x = ["Close", "Cancel"].map { app.buttons[$0].firstMatch }.first { $0.exists }
        if let x { x.tap() } else { app.swipeDown() }
        sleep(1)
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name; a.lifetime = .keepAlways; add(a)
    }

    // MARK: Fixtures

    /// Fictional accounts and a Box, answered in place of the backend.
    private enum Fixture {
        static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        static let owner = "507f1f77bcf86cd799439011"

        static var blocked: [String: Any] { make(connected: [], boxState: "stopped") }
        /// No computer listed: the list loaded, but the claimed Box is not in it.
        static var failed: [String: Any] { make(connected: [], boxState: "running", listDevices: false) }

        static func runtime(_ provider: String, _ label: String) -> [String: Any] {
            ["id": "local_\(owner)_box1_\(provider)", "provider": provider, "label": label, "status": "active", "kind": "local",
             "local": ["ownerUserId": owner, "deviceId": "box1", "deviceLabel": "Computer 1", "online": true, "signedIn": true,
                       "box": ["provider": "instabox"]] as [String: Any]]
        }

        static func make(connected: [String], boxState: String, listDevices: Bool = true) -> [String: Any] {
            let labels = ["claude-code": "Claude Code", "codex": "Codex", "grok": "Grok Build", "antigravity": "Antigravity", "codebuddy": "CodeBuddy"]
            let runtimes = [runtime("opencode", "OpenCode")] + connected.map { runtime($0, labels[$0] ?? $0) }
            let device: [String: Any] = ["deviceId": "box1", "label": "Computer 1", "access": "owner", "online": true,
                                         "box": ["state": boxState], "metricsStatus": "offline", "metrics": NSNull()]
            return [
                "GET /teams": ["status": 200, "body": ["teams": [["id": team, "name": "My workspace", "isOwner": true, "role": "ADMINISTRATOR"]]]],
                "GET /teams/discoverable": ["status": 200, "body": ["teams": []]],
                "GET /teams/\(team)/agent-runtimes": ["status": 200, "body": ["runtimes": runtimes]],
                "GET /teams/\(team)/favorites": ["status": 200, "body": ["entries": [], "revision": 0] as [String: Any]],
                "GET /agent/credential-options": ["status": 200, "body": [:] as [String: Any]],
                "POST /push/devices": ["status": 200, "body": ["ok": true]],
                "GET /agent/conversations": ["status": 200, "body": ["conversations": []]],
                "GET /agent/devices": ["status": 200, "body": ["devices": listDevices ? [device] : []]],
            ]
        }
    }
}
