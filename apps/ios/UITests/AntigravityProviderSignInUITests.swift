import XCTest

/// #7485: signing in to an Antigravity runtime on a computer offers a Gemini API key or a Google
/// Cloud project as well as a Google account. The computer's runtime sends the choices as `choose`
/// and `input` steps; this checks that the phone shows them, hides both secrets and sends back
/// exactly what was chosen or typed. Offline fixture: each step is the next response the test
/// writes, as the runtime would send it.
final class AntigravityProviderSignInUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let runtimeId = "local_507f1f77bcf86cd799439011_mac-mini_antigravity_inst-1"
    private let path = "/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent-runtimes/local_507f1f77bcf86cd799439011_mac-mini_antigravity_inst-1"
    private var live: URL!
    private var sent: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        let name = UUID().uuidString
        live = fixture.deletingLastPathComponent().appending(path: "antigravity-provider-sign-in-\(name).json")
        sent = fixture.deletingLastPathComponent().appending(path: "antigravity-provider-sign-in-\(name).requests")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": runtimeId, "provider": "antigravity", "label": "Antigravity in Mac mini", "status": "active", "kind": "local",
             "local": ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "mac-mini", "deviceLabel": "Mac mini",
                       "instanceId": "inst-1", "online": true, "signedIn": false]],
        ]]]
        responses["GET \(path)/status"] = ["status": 409, "body": ["error": [
            "code": "runtime_login_required", "message": "Sign in to Antigravity on the computer running this agent before it can run conversations."]]]
        show(choose("How do you want to sign in?", [
            ("google", "Google account", "Sign in with your Google account"),
            ("gemini", "Gemini API key", "Or a gateway that serves Gemini"),
            ("google-cloud", "Google Cloud", "A project that bills you, with its own credentials"),
        ]))
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
        try? FileManager.default.removeItem(at: sent)
    }

    /// A Gemini API key: the choice, the endpoint, the key typed in a secure field, and a key
    /// the runtime's check rejects reads as such, with a way to try again.
    func testAGeminiKeyIsChosenTypedHiddenAndSentAsTyped() throws {
        let app = launchAndStart()
        let gemini = choice(app, "Gemini API key")
        XCTAssertTrue(gemini.waitForExistence(timeout: 15), "The sign-in does not offer a Gemini API key")
        XCTAssertTrue(choice(app, "Google account").exists && choice(app, "Google Cloud").exists)
        attach(app, "1-provider-choice")

        next(choose("Which endpoint serves Gemini?", [("api", "Google Gemini API", nil), ("custom", "A gateway that serves it", "Your own base URL")]))
        gemini.tap()
        let endpoint = app.buttons["Google Gemini API"]
        XCTAssertTrue(endpoint.waitForExistence(timeout: 15), "The endpoint question did not follow")
        attach(app, "2-endpoint")

        next(input("Gemini API key", secret: true))
        endpoint.tap()
        let key = app.secureTextFields.firstMatch
        XCTAssertTrue(key.waitForExistence(timeout: 15), "A Gemini key is not asked for in a secure field")
        XCTAssertFalse(app.textFields.matching(NSPredicate(format: "label CONTAINS[c] %@", "Gemini API key")).firstMatch.exists)
        key.tap()
        key.typeText("gm-fictional-key-0123456789")
        attach(app, "3-key-hidden")

        next(["attemptId": "attempt-1", "state": "failed", "error": "Key rejected"])
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.staticTexts["Key rejected"].waitForExistence(timeout: 15), "A rejected key is not reported")
        XCTAssertTrue(app.buttons["Try Again"].exists, "No way to try again")
        attach(app, "4-key-rejected")

        XCTAssertEqual(try codes(), ["gemini", "api", "gm-fictional-key-0123456789"])
    }

    /// Google Cloud: the project and location, then credentials pasted as a service account key,
    /// in a secure field; the sign-in ends on the runtime being ready.
    func testAGoogleCloudProjectIsTypedAndItsKeyIsHiddenAndSentAsTyped() throws {
        let app = launchAndStart()
        let cloud = choice(app, "Google Cloud")
        XCTAssertTrue(cloud.waitForExistence(timeout: 15), "The sign-in does not offer Google Cloud")

        next(input("Google Cloud project ID", placeholder: "my-project"))
        cloud.tap()
        let project = app.textFields["my-project"]
        XCTAssertTrue(project.waitForExistence(timeout: 15), "The project ID is not asked for")
        project.tap()
        project.typeText("acme-fictional-project")
        attach(app, "5-project")

        next(input("Location", placeholder: "global, or a region such as us-central1"))
        app.buttons["Continue"].tap()
        let location = app.textFields["global, or a region such as us-central1"]
        XCTAssertTrue(location.waitForExistence(timeout: 15), "The location is not asked for")
        location.tap()
        location.typeText("global")

        next(input("Service account key (JSON on one line)", secret: true))
        app.buttons["Continue"].tap()
        let key = app.secureTextFields.firstMatch
        XCTAssertTrue(key.waitForExistence(timeout: 15), "A service account key is not asked for in a secure field")
        key.tap()
        let json = #"{"type":"service_account","project_id":"acme-fictional-project"}"#
        key.typeText(json)
        attach(app, "6-service-account-key-hidden")

        next(["attemptId": "attempt-1", "state": "connected"])
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.staticTexts["Antigravity in Mac mini is ready to use."].waitForExistence(timeout: 15), "The sign-in did not end signed in")
        attach(app, "7-signed-in")

        XCTAssertEqual(try codes(), ["google-cloud", "acme-fictional-project", "global", json])
    }

    /// A Google account: the choice, then the Google page, which takes the pasted callback. The frames are what the
    /// backend's `publicLogin` returns for that sequence, with the question's answer no longer marked
    /// as waiting once the page replaces it (`codeSubmitted` is absent from the authorize frame).
    func testGoogleAuthorizePageAfterTheChoiceTakesThePastedCode() throws {
        let app = launchAndStart()
        let google = choice(app, "Google account")
        XCTAssertTrue(google.waitForExistence(timeout: 15), "The sign-in does not offer a Google account")

        next(["attemptId": "attempt-1", "state": "awaiting_authorization",
              "authorizationUrl": "https://accounts.google.com/o/oauth2/auth?state=s"])
        google.tap()
        let field = app.textFields["Authorization code"]
        XCTAssertTrue(field.waitForExistence(timeout: 15), "The Google page offers no field for the pasted code")
        XCTAssertFalse(app.staticTexts["Waiting for Antigravity…"].exists, "The page waits for a code it never asked for")
        attach(app, "8-google-page-paste-field")
        field.tap()
        field.typeText("4/fictional-test-code")

        next(["attemptId": "attempt-1", "state": "connected"])
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.staticTexts["Antigravity in Mac mini is ready to use."].waitForExistence(timeout: 15), "The sign-in did not end signed in")
        attach(app, "9-google-signed-in")

        XCTAssertEqual(try codes(), ["google", "4/fictional-test-code"])
    }

    /// Hermes Agent and Pi send a device page's code inside the step's instructions. The sheet shows it large,
    /// with Copy and the page's button, as it does for a Codex device code. The step is what a phone received.
    func testADeviceCodeInTheInstructionsShowsAsACodeWithCopy() throws {
        let app = launchAndStart()
        let google = choice(app, "Google account")
        XCTAssertTrue(google.waitForExistence(timeout: 15))
        next(step(["kind": "browser", "url": "https://auth.openai.com/codex/device", "instructions": "Enter code: 9FFK-VUL5O"]))
        google.tap()
        XCTAssertTrue(app.staticTexts["9FFK-VUL5O"].waitForExistence(timeout: 15), "The code is not shown as a code")
        XCTAssertFalse(app.staticTexts["Enter code: 9FFK-VUL5O"].exists, "The code is still shown as a plain sentence")
        XCTAssertTrue(app.buttons["Copy"].exists, "There is no Copy button")
        XCTAssertTrue(app.buttons["Open auth.openai.com"].exists, "There is no button to open the page")
        XCTAssertTrue(app.staticTexts["Waiting for approval…"].exists)
        attach(app, "10-device-code-in-instructions")
    }

    // MARK: - Helpers

    private func choose(_ message: String, _ options: [(String, String, String?)]) -> [String: Any] {
        step(["kind": "choose", "message": message, "options": options.map { value, label, hint in
            var option: [String: Any] = ["value": value, "label": label]
            if let hint { option["hint"] = hint }
            return option
        }])
    }

    private func input(_ message: String, placeholder: String? = nil, secret: Bool = false) -> [String: Any] {
        var step: [String: Any] = ["kind": "input", "message": message]
        if let placeholder { step["placeholder"] = placeholder }
        if secret { step["secret"] = true }
        return self.step(step)
    }

    private func step(_ step: [String: Any]) -> [String: Any] {
        ["attemptId": "attempt-1", "state": "awaiting_authorization", "step": step]
    }

    /// What the app shows now: the sign-in start and the polling both answer with it.
    private func show(_ login: [String: Any]) {
        responses["POST \(path)/login"] = ["status": 202, "body": login]
        responses["GET \(path)/login"] = ["status": 200, "body": login]
        write()
    }

    /// What the runtime answers to the next choice or value; the polling keeps the current step
    /// until the app has taken the answer.
    private func next(_ login: [String: Any]) {
        responses["POST \(path)/login/code"] = ["status": 200, "body": login]
        write()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in show(login) }
    }

    private func write() {
        try? JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    /// The `code` of every answer the app sent, in order.
    private func codes() throws -> [String] {
        let lines = try String(contentsOf: sent, encoding: .utf8).split(separator: "\n")
        return try lines.compactMap { line in
            let entry = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
            guard entry["request"] as? String == "POST \(path)/login/code" else { return nil }
            return (entry["body"] as? [String: Any])?["code"] as? String
        }
    }

    /// A choice is one button whose label is the option followed by its hint.
    private func choice(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }

    private func launchAndStart() -> XCUIApplication {
        write()
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path, "NUPHOS_PREVIEW_REQUESTS": sent.path]
        app.launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "The signed-out runtime is not listed")
        row.tap()
        let start = app.buttons["Sign In"]
        XCTAssertTrue(start.waitForExistence(timeout: 15), "The runtime offers no Sign In")
        start.tap()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
