import XCTest

/// The settings card (#5953) on a real backend, through the app's own sign-in: a Bot's own session
/// (the task view) and the Bot's chat, each with `update_self` results the backend recorded. It
/// needs a development backend that logs sign-in codes and is skipped without one:
///
///     TEST_RUNNER_NUPHOS_E2E_API=http://127.0.0.1:4000 TEST_RUNNER_NUPHOS_E2E_OTP_LOG=/path/to/backend.log \
///     TEST_RUNNER_NUPHOS_E2E_EMAIL=… TEST_RUNNER_NUPHOS_E2E_TEAM=… TEST_RUNNER_NUPHOS_E2E_BOT=… \
///     TEST_RUNNER_NUPHOS_E2E_CHAT=… xcodebuild test -only-testing:nuphos-iosUITests/SettingsCardLiveUITests ...
///
/// Expects the app signed out with no saved accounts. Never point it at production.
final class SettingsCardLiveUITests: XCTestCase {
    private var api: URL!
    private var otpLog: String!
    private var email: String!
    private var team: String!
    private var bot: String!
    private var chat: String!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let api = env["NUPHOS_E2E_API"].flatMap(URL.init(string:)), let log = env["NUPHOS_E2E_OTP_LOG"],
              let email = env["NUPHOS_E2E_EMAIL"], let team = env["NUPHOS_E2E_TEAM"],
              let bot = env["NUPHOS_E2E_BOT"], let chat = env["NUPHOS_E2E_CHAT"] else {
            throw XCTSkip("Set NUPHOS_E2E_API, _OTP_LOG, _EMAIL, _TEAM, _BOT and _CHAT to run against a local backend")
        }
        try XCTSkipIf(api.host == "api.nuphos.ai", "This test signs in and must not run against production")
        (self.api, otpLog, self.email, self.team, self.bot, self.chat) = (api, log, email, team, bot, chat)
    }

    func testABotsOwnSessionShowsTheSettingsCard() {
        let app = launch(link: "agent/\(bot!)")
        signIn(app)
        assertCard(app, "task")
    }

    func testABotsChatShowsTheSettingsCard() {
        let app = launch(link: "agent/\(chat!)")
        signIn(app)
        assertCard(app, "bot-chat")
    }

    private func assertCard(_ app: XCUIApplication, _ name: String) {
        let card = app.descendants(matching: .any)["settingsChange.card"].firstMatch
        let found = card.waitForExistence(timeout: 40)
        if !found { capture("\(name)-missing") }
        XCTAssertTrue(found, "no settings card in \(name)")
        XCTAssertTrue(app.staticTexts["Settings changed"].firstMatch.exists)
        sleep(2)
        capture("\(name)-card")
        app.buttons["Show changes"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Hide changes"].waitForExistence(timeout: 5))
        sleep(1)
        capture("\(name)-diff")
    }

    private func launch(link: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-apiBaseURL", api.absoluteString, "-preview-no-push"]
        if let link { app.launchArguments += ["-open-links", "https://nuphos.ai/teams/\(team!)/\(link)"] }
        app.launchEnvironment = ["NUPHOS_ONBOARDING_ANY_SERVER": "1"]
        app.launch()
        return app
    }

    private func signIn(_ app: XCUIApplication) {
        let welcome = app.buttons["Sign in or create an account"]
        if welcome.waitForExistence(timeout: 20) { welcome.tap() }
        let field = app.textFields["login.email"]
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        let sent = codes().count
        field.tap()
        field.typeText(email)
        app.buttons["login.submit"].tap()
        let codeField = app.textFields["login.code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 15))
        var code: String?
        for _ in 0..<60 where code == nil {
            let all = codes()
            if all.count > sent { code = all.last } else { usleep(250_000) }
        }
        guard let code else { return XCTFail("no sign-in code for \(email!)") }
        codeField.tap()
        codeField.typeText(code)
        let agree = app.buttons["Agree and continue"]
        if agree.waitForExistence(timeout: 10) { agree.tap() }
    }

    private func codes() -> [String] {
        let log = (try? String(contentsOfFile: otpLog, encoding: .utf8)) ?? ""
        return log.split(separator: "\n").compactMap { line in
            guard line.contains("auth.email_otp.dev_code"),
                  let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                  object["email"] as? String == email else { return nil }
            return object["sign_in_code"] as? String
        }
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
