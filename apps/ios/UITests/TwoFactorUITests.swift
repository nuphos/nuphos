import XCTest

/// Two-factor authentication on offline fixtures: the sign-in's second step,
/// turning it on from the account sheet, and the step-up prompt.
final class TwoFactorUITests: XCTestCase {
    private func launch(_ arguments: [String], fixture: String) -> XCUIApplication {
        let path = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(fixture)")
        let app = XCUIApplication()
        app.launchArguments = arguments + ["-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": path.path]
        app.launch()
        return app
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func openTwoFactor(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 15))
        app.buttons["Account"].tap()
        tapRow("Two-factor authentication", in: app)
    }

    /// The account rows sit below the fold of the account sheet.
    private func tapRow(_ label: String, in app: XCUIApplication) {
        let row = app.buttons[label]
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 5))
        for _ in 0..<6 where !row.isHittable { app.swipeUp() }
        XCTAssertTrue(row.isHittable)
        row.tap()
    }

    func testASignInThatNeedsACodeAsksForIt() {
        let app = launch(["-preview-login"], fixture: "mfa-responses.json")
        let email = app.textFields["login.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("123456")
        XCTAssertTrue(app.textFields["mfa.code"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Use a recovery code"].exists)
        capture("Sign-in second step")
    }

    func testTurningItOnShowsTheKeyThenTheRecoveryCodes() {
        let app = launch(["-preview-home"], fixture: "mfa-responses.json")
        openTwoFactor(app)
        XCTAssertTrue(app.buttons["Turn on"].waitForExistence(timeout: 5))
        capture("Two-factor off")
        app.buttons["Turn on"].tap()
        let code = app.textFields["mfa.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        capture("Two-factor setup")
        code.tap()
        code.typeText("123456")
        XCTAssertTrue(app.staticTexts["k7mw-3pqa-x9tr-h2cn"].waitForExistence(timeout: 5))
        capture("Recovery codes")
    }

    func testSigningInAgainToTurnItOnComesBackToIt() {
        let app = launch(["-preview-home"], fixture: "mfa-sign-in-again-responses.json")
        openTwoFactor(app)
        app.buttons["Turn on"].tap()
        let again = app.buttons["Sign out and sign in again"]
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        capture("Sign in again")
        again.tap()
        let email = app.textFields["login.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("123456")
        // Back on two-factor authentication, not on the home screen.
        XCTAssertTrue(app.buttons["Turn on"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.navigationBars["Two-factor authentication"].exists)
        capture("Back on two-factor after signing in")
    }

    func testAnActionThatNeedsACodeAsksBeforeRetrying() {
        let app = launch(["-preview-home"], fixture: "mfa-on-responses.json")
        openTwoFactor(app)
        XCTAssertTrue(app.buttons["Turn off"].waitForExistence(timeout: 5))
        capture("Two-factor on")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        tapRow("Signed-in devices", in: app)
        XCTAssertTrue(app.navigationBars["Confirm it’s you"].waitForExistence(timeout: 5))
        capture("Step-up prompt")
        // A recovery code does not come from the authenticator app, so the prompt says so.
        let subtitle = app.staticTexts["mfa.subtitle"]
        XCTAssertEqual(subtitle.label, "Enter a code from your authenticator app to continue.")
        app.buttons["mfa.recovery-toggle"].tap()
        XCTAssertEqual(subtitle.label, "Enter one of the recovery codes you saved when you turned on two-factor authentication.")
        capture("Step-up prompt, recovery code")
        app.buttons["mfa.recovery-toggle"].tap()
        XCTAssertEqual(subtitle.label, "Enter a code from your authenticator app to continue.")
    }
}
