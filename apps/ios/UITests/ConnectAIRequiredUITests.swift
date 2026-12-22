import XCTest

/// Connecting an AI subscription after claiming the cloud computer is required (#7651): while nothing is
/// connected, no path leaves the step, and Continue to naming opens only once an account is connected.
/// Each test runs in light and dark and attaches the screens, so the evidence for a head comes from here.
final class ConnectAIRequiredUITests: XCTestCase {

    // MARK: Tests

    /// Nothing connected: Continue is disabled, there is no Connect later, no Back, and a swipe back or a
    /// tap on the disabled Continue stays on the step. The sheets that help someone with no subscription
    /// open and close without leaving it.
    func testNothingConnectedHasNoWayOut() throws {
        for dark in [false, true] {
            let tag = "zero-\(dark ? "dark" : "light")"
            let app = try launchTour(connected: [], dark: dark)
            let header = try reachConnectAI(app)
            shot("\(tag)-1-list")

            let next = app.buttons["connect-ai.continue"]
            XCTAssertTrue(next.exists, "No Continue under the list")
            XCTAssertFalse(next.isEnabled, "Continue is enabled with nothing connected")
            assertNoSkip(app)
            assertNoWayBack(app, header)
            next.tap()   // A disabled Continue does nothing.
            sleep(1)
            XCTAssertTrue(header.exists, "A tap on the disabled Continue left the step")
            assertNotNaming(app)

            app.buttons["connect-ai.none"].tap()
            XCTAssertTrue(app.buttons["connect-ai.signup.claude-code"].waitForExistence(timeout: 10), "No Get a subscription sheet")
            shot("\(tag)-2-get-subscription")
            close(app)
            XCTAssertTrue(header.exists, "Closing the sheet left the step")

            app.buttons["connect-ai.codex"].tap()
            sleep(2)
            shot("\(tag)-3-codex-guide")
            let turnedOn = app.buttons["I’ve turned it on"].firstMatch
            if turnedOn.exists { turnedOn.tap(); sleep(2); shot("\(tag)-4-codex-signin") }
            close(app)
            XCTAssertTrue(header.exists, "Closing the sign-in left the step")
            XCTAssertFalse(app.buttons["connect-ai.continue"].isEnabled, "Continue is enabled after closing a sign-in that did not finish")
            assertNoSkip(app)
            assertNotNaming(app)
            app.terminate()
        }
    }

    /// One account connected: Continue opens, and it is the only way on, to the naming page pushed over the step.
    func testContinueOpensNamingOnlyOnceConnected() throws {
        for dark in [false, true] {
            let tag = "one-\(dark ? "dark" : "light")"
            let app = try launchTour(connected: ["claude-code"], dark: dark)
            let header = try reachConnectAI(app)
            XCTAssertTrue(app.descendants(matching: .any)["connect-ai.claude-code.connected"].firstMatch.waitForExistence(timeout: 10), "Claude Code is not marked Connected")
            shot("\(tag)-1-list")
            let next = app.buttons["connect-ai.continue"]
            XCTAssertTrue(next.isEnabled, "Continue is disabled with an account connected")
            assertNoSkip(app)
            assertNoWayBack(app, header)

            next.tap()
            XCTAssertTrue(header.waitForNonExistence(timeout: 10), "Continue did not leave the step")
            XCTAssertTrue(app.staticTexts["Next, give your first Bot a name."].firstMatch.waitForExistence(timeout: 10), "Continue did not open naming")
            sleep(1)
            shot("\(tag)-5-after-continue")
            app.terminate()
        }
    }

    /// A computer that is not running, and a list that did not load, offer Try again and nothing else, so
    /// the step can be retried and never dead-ends or lets the person past it.
    func testBlockedAndLoadFailedOfferOnlyTryAgain() throws {
        for dark in [false, true] {
            for (name, marker, fixture) in [("blocked", "connect-ai.blocked", Fixture.blocked), ("failed", "connect-ai.load-failed", Fixture.failed)] {
                let app = launch(fixture, dark: dark, args: ["-connect-ai-direct"])
                XCTAssertTrue(app.staticTexts[marker].waitForExistence(timeout: 20), "No \(marker) state")
                XCTAssertTrue(app.buttons["Try again"].exists, "\(name) has no Try again")
                assertNoSkip(app)
                XCTAssertFalse(app.buttons["connect-ai.continue"].exists, "\(name) offers Continue")
                // Try again reloads and lands in the same state, still with no way past.
                app.buttons["Try again"].tap()
                XCTAssertTrue(app.staticTexts[marker].waitForExistence(timeout: 20), "\(name) did not stay blocked after Try again")
                assertNoSkip(app)
                sleep(1)
                shot("\(name)-\(dark ? "dark" : "light")")
                app.terminate()
            }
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
        XCTAssertTrue(header.exists, "The edge swipe left the step")
    }

    /// Naming is not reached: its Create button and its title are not there.
    private func assertNotNaming(_ app: XCUIApplication) {
        XCTAssertFalse(app.buttons["Create"].exists, "The naming page is open")
        XCTAssertFalse(app.staticTexts["Name your first Bot"].exists, "The naming page is open")
    }

    // MARK: Launch

    private func launchTour(connected: [String], dark: Bool) throws -> XCUIApplication {
        launch(Fixture.make(connected: connected, boxState: "running"), dark: dark, args: ["-cloud-tour"])
    }

    /// Through the tour's pages and the claim to the Connect AI page.
    private func reachConnectAI(_ app: XCUIApplication) throws -> XCUIElement {
        let claim = app.buttons["Claim my computer"]
        for _ in 0..<25 where !(claim.exists && claim.isHittable) {
            if let next = ["Continue", "Next", "Later", "Skip"].lazy.map({ app.buttons[$0].firstMatch }).first(where: { $0.exists && $0.isHittable }) { next.tap() }
            sleep(1)
        }
        XCTAssertTrue(claim.isHittable, "No claim button")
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

    private func launch(_ responses: [String: Any], dark: Bool, args: [String]) -> XCUIApplication {
        continueAfterFailure = true
        let file = FileManager.default.temporaryDirectory.appending(path: "connect-ai-required-\(UUID().uuidString).json")
        try? JSONSerialization.data(withJSONObject: responses).write(to: file)
        XCUIDevice.shared.appearance = dark ? .dark : .light
        let app = XCUIApplication()
        app.launchArguments = args
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": file.path]
        app.launch()
        return app
    }

    private func close(_ app: XCUIApplication) {
        if app.buttons["Close"].firstMatch.exists { app.buttons["Close"].firstMatch.tap() } else { app.swipeDown() }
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
            let labels = ["claude-code": "Claude Code", "codex": "Codex", "grok": "Grok Build", "codebuddy": "CodeBuddy"]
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
