import XCTest

final class LoginUITests: XCTestCase {
    private func launch(fixtureName: String = "login-responses.json") -> XCUIApplication {
        launch(fixture: URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(fixtureName)"))
    }

    private func launch(fixture: URL) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-login", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        XCTAssertTrue(app.buttons["login.apple"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["login.google"].exists)
        return app
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testProvidersAndEmailAreReachableAndTheCodeVerifiesRetriesAndGoesBackKeepingTheEmail() {
        let app = launch()
        capture("Login entry")
        XCTAssertTrue(app.buttons["login.google"].isHittable)
        XCTAssertFalse(app.buttons["login.email-option"].exists)
        let email = app.textFields["login.email"]
        if !email.isHittable { app.swipeUp() }
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertTrue(email.isHittable)
        capture("Login — email controls")
        XCTAssertFalse(app.buttons["login.submit"].isEnabled)
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["login.google"].exists)
        capture("Email verification")
        code.tap()
        code.typeText("123")
        XCTAssertFalse(app.buttons["login.submit"].isEnabled)
        XCTAssertFalse(app.staticTexts["login.error"].exists)
        code.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertEqual(code.value as? String, "12")
        code.typeText("3456")
        capture("Six-digit code entered")
        XCTAssertTrue(app.staticTexts["login.error"].waitForExistence(timeout: 5))
        XCTAssertTrue(code.exists)
        XCTAssertNotEqual(code.value as? String, "123456", "A refused code is offered again")
        XCTAssertFalse(app.buttons["login.submit"].isEnabled)
        app.swipeUp()
        app.buttons["login.change-email"].tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, "alex@example.com")
        XCTAssertTrue(app.buttons["login.submit"].exists)

        app.buttons["login.submit"].tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, "alex@example.com")
    }

    /// The server takes the code, then the sign-in cannot finish: the code screen says why and drops
    /// the spent code rather than offer it again (#7035).
    func testACodeTheServerTookShowsWhySignInDidNotFinish() {
        let app = launch(fixtureName: "spent-code-responses.json")
        let email = app.textFields["login.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("123456")
        let error = app.staticTexts["login.error"]
        XCTAssertTrue(error.waitForExistence(timeout: 15), "The code screen hides why the sign-in did not finish")
        XCTAssertTrue(error.label.contains("The server is unavailable"), error.label)
        XCTAssertNotEqual(code.value as? String, "123456", "The spent code is offered again")
        XCTAssertFalse(app.buttons["login.submit"].isEnabled)
        capture("Code screen after a sign-in that could not finish")
    }

    /// The server refuses a second code within a minute: the code screen opens anyway, since the last
    /// code still works there, and says that no new one was sent.
    func testARefusedCodeRequestStillOpensTheCodeScreenAndSaysNoCodeWasSent() throws {
        let source = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/login-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: source)) as? [String: Any])
        responses["POST /auth/email/verify-code"] = ["status": 400, "body": ["error": [
            "code": "otp_invalid", "message": "Incorrect or expired code",
        ]]]
        let fixture = FileManager.default.temporaryDirectory.appending(path: "refused-code-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: fixture) }
        try JSONSerialization.data(withJSONObject: responses).write(to: fixture)

        let app = launch(fixture: fixture)
        let email = app.textFields["login.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        let error = app.staticTexts["login.error"]
        XCTAssertFalse(error.exists)
        app.buttons["login.change-email"].tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))

        responses["POST /auth/email/request-code"] = ["status": 429, "body": ["error": [
            "code": "otp_cooldown", "message": "Please wait before requesting another code",
        ]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: fixture)
        app.buttons["login.submit"].tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5), "A refused request leaves no way to enter the last code")
        XCTAssertTrue(error.waitForExistence(timeout: 5), "The code screen does not say that no code was sent")
        XCTAssertEqual(error.label, "No new code was sent. Enter the last one if you just got it, or try again later.")
        capture("Code screen when no new code was sent")

        code.tap()
        code.typeText("123456")
        let wrong = "Incorrect or expired code. Request a new code if needed."
        let refused = expectation(for: NSPredicate(format: "label == %@", wrong), evaluatedWith: error)
        wait(for: [refused], timeout: 10)
        capture("Code screen after a wrong or expired code")

        app.buttons["login.change-email"].tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertFalse(error.exists, "The code screen's error follows back to the email screen")
    }

    /// A self-hosted server (the fixture's, without the stand-in) has no onboarding: no welcome and no
    /// language, straight to the sign-in form.
    func testSelfHostedServerOpensTheSignInFormAndAddingAnAccountStartsItEmpty() {
        let app = launch(fixtureName: "accounts-responses.json")
        XCTAssertTrue(app.textFields["login.email"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Sign in or create an account"].exists, "A self-hosted server opens the welcome")
        XCTAssertFalse(app.descendants(matching: .any)["onboarding.language"].firstMatch.exists,
                       "A self-hosted server offers the onboarding language")
        XCTAssertFalse(app.buttons["Back"].exists)

        let email = app.textFields["login.email"]
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("123456")
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 10))
        account.tap()
        app.buttons["account.current"].tap()
        app.buttons["Add account"].tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, email.placeholderValue)
        XCTAssertFalse(code.exists)
        app.buttons["Back"].tap()
        XCTAssertTrue(account.waitForExistence(timeout: 10))
        account.tap()
        app.buttons["account.current"].tap()
        app.buttons["Account options for alex@example.com"].tap()
        app.buttons["Sign out"].firstMatch.tap()
        app.sheets.buttons["Sign out"].tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
    }

    /// Nuphos Cloud (the fixture's preview server stands in) opens with the animated welcome and its
    /// language every time someone signs in: on first launch, when adding an account, and after signing out.
    func testCloudOpensTheWelcomeOnFirstLaunchAddingAnAccountAndSigningOut() {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/accounts-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-login", "-preview-no-push", "-onboardingAnyServer", "YES"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let start = app.buttons["Sign in or create an account"]
        let language = app.descendants(matching: .any)["onboarding.language"].firstMatch
        let email = app.textFields["login.email"]

        XCTAssertTrue(start.waitForExistence(timeout: 10), "The first launch does not open the welcome")
        XCTAssertTrue(language.exists, "The welcome does not offer the language")
        XCTAssertFalse(email.exists)
        capture("First launch welcome")
        start.tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertFalse(language.exists, "The sign-in form repeats the welcome's language")
        XCTAssertTrue(app.buttons["Back"].exists, "The sign-in form opened from the welcome has no Back")
        capture("Sign-in form from the welcome")
        app.buttons["Back"].tap()
        XCTAssertTrue(start.waitForExistence(timeout: 5), "Back from the sign-in form does not return to the welcome")
        start.tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        email.tap()
        email.typeText("richard@piedpiper.example")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("123456")

        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 10))
        account.tap()
        app.buttons["account.current"].tap()
        app.buttons["Add account"].tap()
        XCTAssertTrue(start.waitForExistence(timeout: 5), "Adding an account does not open the welcome")
        XCTAssertTrue(language.exists, "Adding an account does not offer the language")
        capture("Add account welcome")
        start.tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Account options for alex@example.com"].exists, "The saved account is not listed")
        app.buttons["Back"].tap()
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        app.buttons["Back"].tap()
        XCTAssertTrue(account.waitForExistence(timeout: 10), "Back from the welcome does not return to the account in use")

        account.tap()
        app.buttons["account.current"].tap()
        app.buttons["Account options for alex@example.com"].tap()
        app.buttons["Sign out"].firstMatch.tap()
        app.sheets.buttons["Sign out"].tap()
        XCTAssertTrue(start.waitForExistence(timeout: 5), "Signing out does not open the welcome")
        let sheetGone = expectation(for: NSPredicate(format: "exists == false"),
                                    evaluatedWith: app.navigationBars["Account"])
        wait(for: [sheetGone], timeout: 10)
        XCTAssertTrue(start.isHittable, "The account sheet stays over the welcome after signing out")
        XCTAssertTrue(language.exists, "Signing out does not offer the language")
        XCTAssertFalse(app.buttons["Back"].exists, "Signed out, the welcome has nowhere to go back to")
        capture("Sign-out welcome")
    }

    func testPasswordIsASecondaryPathOnTheSameScreen() {
        let app = launch()
        let toggle = app.buttons["login.password"]
        XCTAssertTrue(toggle.exists)
        XCTAssertFalse(app.secureTextFields["login.password-field"].exists)
        let email = app.textFields["login.email"]
        email.tap()
        email.typeText("review@example.com")
        if !toggle.isHittable { app.swipeUp() }
        toggle.tap()
        let password = app.secureTextFields["login.password-field"]
        XCTAssertTrue(password.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["login.submit"].isEnabled)
        password.tap()
        password.typeText("not-the-password")
        capture("Login — password path")
        app.buttons["login.submit"].tap()
        XCTAssertTrue(app.staticTexts["login.error"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["login.code"].exists)
        if !toggle.isHittable { app.swipeUp() }
        toggle.tap()
        XCTAssertFalse(password.exists)
        XCTAssertEqual(email.value as? String, "review@example.com")
    }
}
