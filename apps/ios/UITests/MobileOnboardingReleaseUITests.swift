import XCTest

/// The mobile onboarding a new account is routed to after sign-in (#5585), driven through the real
/// RootView against a local backend, so it can run on a Release build. It needs a development
/// backend that logs sign-in codes (`NUPHOS_DEV_EMAIL_OTP_LOG=true`) and is skipped without one:
///
///     TEST_RUNNER_NUPHOS_E2E_API=http://127.0.0.1:4000 \
///     TEST_RUNNER_NUPHOS_E2E_OTP_LOG=/path/to/backend.log \
///     xcodebuild test -configuration Release -only-testing:nuphos-iosUITests/MobileOnboardingReleaseUITests ...
///
/// Each test expects the app signed out with no saved accounts (for example after
/// `xcrun simctl uninstall` and `xcrun simctl keychain <device> reset`). Never point it at production.
final class MobileOnboardingReleaseUITests: XCTestCase {
    private var api: URL!
    private var otpLog: String!
    private let run = String(UUID().uuidString.prefix(8)).lowercased()

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let api = env["NUPHOS_E2E_API"].flatMap(URL.init(string:)), let log = env["NUPHOS_E2E_OTP_LOG"] else {
            throw XCTSkip("Set NUPHOS_E2E_API and NUPHOS_E2E_OTP_LOG to run against a local backend")
        }
        try XCTSkipIf(api.host == "api.nuphos.ai", "This test creates accounts and must not run against production")
        self.api = api
        otpLog = log
    }

    // MARK: Scenarios

    func testFirstSignInOpensTheWelcomeWithTheOnboardingLanguage() {
        let app = launch()
        XCTAssertTrue(welcome(app).waitForExistence(timeout: 20), "the first sign-in does not open the welcome")
        XCTAssertTrue(app.descendants(matching: .any)["onboarding.language"].firstMatch.exists,
                      "the welcome does not offer the onboarding language")
        capture("Welcome with the onboarding language")
    }

    func testNewAccountSeesTheTourAndSkippingItLeadsHomeOnRelaunch() throws {
        let app = launch()
        signIn(app, email: "richard.hendricks+\(run)@example.com")
        XCTAssertTrue(waitFor(tour(app), timeout: 30, never: [home(app)]),
                      "a new account with no workspace landed on Home instead of the onboarding tour")
        capture("First tour page for a new account")

        // Skipping the free computer ("I'll use my own computer") finishes the onboarding.
        try skipTour(app)
        XCTAssertTrue(home(app).waitForExistence(timeout: 20), "skipping the tour did not lead Home")
        XCTAssertTrue(app.tabBars.buttons["Bots"].isSelected)
        capture("Bots after onboarding")

        app.terminate()
        app.launch()
        XCTAssertTrue(waitFor(home(app), timeout: 20, never: [tour(app), checking(app)]),
                      "a relaunch after skipping the tour did not go straight Home")
    }

    func testAccountWithATeamGoesHomeWithNoTourAndLaterLaunchesSkipTheCheck() throws {
        let email = "gavin.belson+\(run)@example.com"
        let token = try signInThroughAPI(email)
        _ = try createTeam(token: token, name: "Hooli")

        let app = launch()
        signIn(app, email: email)
        XCTAssertTrue(waitFor(home(app), timeout: 30, never: [tour(app)]),
                      "an account with a workspace was shown the onboarding tour")
        capture("Home for an account with a workspace")

        // Settled: the next launch decides without the network.
        app.terminate()
        app.launch()
        XCTAssertTrue(waitFor(home(app), timeout: 20, never: [tour(app), checking(app)]),
                      "a settled account waited on the onboarding check")

        // Not settled (as after an update from a build without this list), but the launch cache
        // holds this account's Home: still no check.
        sleep(3)
        app.terminate()
        app.launchArguments += ["-mobileOnboarding.settled", "()"]
        app.launch()
        XCTAssertTrue(waitFor(home(app), timeout: 20, never: [tour(app), checking(app)]),
                      "an account whose launch cache matches waited on the onboarding check")
    }

    func testInvitedAccountGoesHomeAndASecondAccountIsDecidedOnItsOwn() throws {
        let inviter = try signInThroughAPI("erlich.bachman+\(run)@example.com")
        let team = try createTeam(token: inviter, name: "Aviato")
        let invited = "dinesh.chugtai+\(run)@example.com"
        try invite(token: inviter, teamId: team, email: invited)

        let app = launch()
        signIn(app, email: invited)
        XCTAssertTrue(waitFor(home(app), timeout: 30, never: [tour(app)]),
                      "an invited account with no workspace was shown the onboarding tour")

        app.tabBars.buttons["Tasks"].tap()
        home(app).tap()
        app.buttons["account.current"].tap()
        let add = app.buttons["Add account"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        // The second account may be new and about to see the onboarding, so it starts at the welcome too.
        XCTAssertTrue(welcome(app).waitForExistence(timeout: 10), "adding an account does not open the welcome")
        XCTAssertTrue(app.descendants(matching: .any)["onboarding.language"].firstMatch.exists,
                      "adding an account does not offer the onboarding language")
        capture("Add account welcome")
        signIn(app, email: "jared.dunn+\(run)@example.com")
        XCTAssertTrue(waitFor(tour(app), timeout: 30, never: [home(app)]),
                      "a new second account on the same device was not shown the onboarding tour")
        try skipTour(app)
        XCTAssertTrue(home(app).waitForExistence(timeout: 20))
        XCTAssertTrue(app.tabBars.buttons["Bots"].isSelected)
        capture("Bots after adding a second account")
    }

    /// The local backend's free Box is listed but never starts, like a real one stuck starting: a
    /// minute in, the claim screen offers Continue, which goes Home while the computer keeps starting.
    /// Notifications are not asked for until Home, so the system prompt covers neither AI data
    /// sharing nor the tour.
    func testAFreeComputerStillStartingAfterAMinuteOffersContinueHome() throws {
        let app = launch()
        signIn(app, email: "monica.hall+\(run)@example.com")
        XCTAssertTrue(waitFor(tour(app), timeout: 30, never: [home(app)]),
                      "a new account with no workspace landed on Home instead of the onboarding tour")
        try claimComputer(app)

        let slow = app.descendants(matching: .any)["onboarding.claim.slow"].firstMatch
        XCTAssertTrue(waitFor(slow, timeout: 120, never: [home(app)]),
                      "a computer still starting after a minute does not say it is taking longer")
        let next = app.buttons["Continue"].firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 5) && next.isHittable, "the slow computer offers no Continue")
        capture("Free computer taking longer than usual")
        XCTAssertEqual(alertsSeen, 0, "the notification prompt showed before Home, over consent or the tour")

        next.tap()
        XCTAssertTrue(home(app).waitForExistence(timeout: 20), "Continue on a slow computer did not lead Home")
        let prompt = springboard.alerts.firstMatch
        XCTAssertTrue(prompt.waitForExistence(timeout: 15), "Home did not ask for notifications")
        capture("Notification prompt on Home")
        dismissSystemAlert()
    }

    /// Claiming makes the account's team, so an app closed before the first Bot has one when it opens
    /// again. It returns to the free computer until the onboarding is finished, not to an empty Home.
    func testReopeningAfterTheClaimReturnsToTheFreeComputerUntilFinished() throws {
        let app = launch()
        signIn(app, email: "bertram.gilfoyle+\(run)@example.com")
        XCTAssertTrue(waitFor(tour(app), timeout: 30, never: [home(app)]),
                      "a new account with no workspace landed on Home instead of the onboarding tour")
        try claimComputer(app)
        let starting = app.descendants(matching: .any)["onboarding.claim.status"].firstMatch
        XCTAssertTrue(waitFor(starting, timeout: 20, never: [home(app)]), "the claimed computer never started")
        sleep(3)
        capture("Claimed, before closing the app")

        app.terminate()
        app.launch()
        XCTAssertTrue(waitFor(starting, timeout: 40, never: [home(app)]),
                      "reopening after the claim left the onboarding for a Home with no Bots")
        capture("Back at the free computer after reopening")

        // Continue on the slow computer finishes the onboarding, so the next launch goes Home.
        let slow = app.descendants(matching: .any)["onboarding.claim.slow"].firstMatch
        XCTAssertTrue(waitFor(slow, timeout: 120, never: [home(app)]))
        app.buttons["Continue"].firstMatch.tap()
        XCTAssertTrue(waitFor(home(app), timeout: 20, never: []), "Continue on a slow computer did not lead Home")
        app.terminate()
        app.launch()
        XCTAssertTrue(waitFor(home(app), timeout: 20, never: [tour(app), checking(app)]),
                      "a finished onboarding opened again")
    }

    // MARK: App

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-apiBaseURL", api.absoluteString]
        app.launchEnvironment = ["NUPHOS_ONBOARDING_ANY_SERVER": "1"]
        app.launch()
        return app
    }

    private func tour(_ app: XCUIApplication) -> XCUIElement { app.descendants(matching: .any)["onboarding.tour"].firstMatch }
    private func checking(_ app: XCUIApplication) -> XCUIElement { app.descendants(matching: .any)["onboarding.checking"].firstMatch }
    private func home(_ app: XCUIApplication) -> XCUIElement { app.buttons["Account"].firstMatch }
    private func welcome(_ app: XCUIApplication) -> XCUIElement { app.buttons["Sign in or create an account"] }

    /// Signs in with an email code, and agrees to AI data sharing when asked.
    private func signIn(_ app: XCUIApplication, email: String) {
        // Nuphos Cloud, or the local server standing in, opens at the welcome.
        if welcome(app).waitForExistence(timeout: 20) { welcome(app).tap() }
        let field = app.textFields["login.email"]
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        let sent = codes(for: email).count
        field.tap()
        field.typeText(email)
        app.buttons["login.submit"].tap()
        let codeField = app.textFields["login.code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 15))
        guard let code = waitForCode(email, after: sent) else { return XCTFail("no sign-in code for \(email)") }
        codeField.tap()
        codeField.typeText(code)
        let agree = app.buttons["Agree and continue"]
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            dismissSystemAlert()
            if agree.exists { agree.tap(); return }
            if tour(app).exists || home(app).exists { return }
            usleep(200_000)
        }
    }

    /// Moves through the tour to the free computer and claims it.
    private func claimComputer(_ app: XCUIApplication) throws {
        let claim = app.buttons["Claim my computer"]
        for _ in 0..<20 where !(claim.exists && claim.isHittable) {
            if let next = ["Continue", "Next", "Later", "Skip"].lazy.map({ app.buttons[$0].firstMatch })
                .first(where: { $0.exists && $0.isHittable }) {
                next.tap()
            }
            sleep(2)
        }
        XCTAssertTrue(claim.isHittable, "the tour never offered the free computer")
        claim.tap()
    }

    /// Moves through the tour to the free computer, then chooses the person's own computer.
    private func skipTour(_ app: XCUIApplication) throws {
        let own = app.buttons["I’ll use my own computer"]
        for _ in 0..<20 {
            dismissSystemAlert()
            if own.exists && own.isHittable { own.tap(); return }
            if let next = ["Continue", "Next", "Later", "Skip"].lazy.map({ app.buttons[$0].firstMatch })
                .first(where: { $0.exists && $0.isHittable }) {
                next.tap()
            }
            sleep(2)
        }
        XCTFail("the tour never offered “I’ll use my own computer”")
    }

    /// True once `element` appears, false if it does not in time or one of `never` shows first.
    private func waitFor(_ element: XCUIElement, timeout: TimeInterval, never: [XCUIElement]) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            dismissSystemAlert()
            // Named by position: reading the element again could race it disappearing.
            if let shown = never.firstIndex(where: { $0.exists }) {
                capture("Unexpected screen \(shown)")
                return false
            }
            if element.exists { return true }
            usleep(150_000)
        }
        capture("Timed out")
        return false
    }

    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    /// System alerts dismissed so far: a Release build asks for notifications once Home opens.
    private var alertsSeen = 0

    private func dismissSystemAlert() {
        let alert = springboard.alerts.firstMatch
        guard alert.exists else { return }
        alertsSeen += 1
        let deny = alert.buttons["Don’t Allow"]
        (deny.exists ? deny : alert.buttons.firstMatch).tap()
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // MARK: Local backend

    private func codes(for email: String) -> [String] {
        let log = (try? String(contentsOfFile: otpLog, encoding: .utf8)) ?? ""
        return log.split(separator: "\n").compactMap { line in
            guard line.contains("auth.email_otp.dev_code"),
                  let data = line.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  object["email"] as? String == email else { return nil }
            return object["sign_in_code"] as? String
        }
    }

    private func waitForCode(_ email: String, after count: Int) -> String? {
        for _ in 0..<60 {
            let all = codes(for: email)
            if all.count > count { return all.last }
            usleep(250_000)
        }
        return nil
    }

    private func call(_ path: String, token: String? = nil, body: [String: Any]) throws -> [String: Any] {
        var request = URLRequest(url: api.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        var result: Result<Data, Error> = .failure(URLError(.timedOut))
        let done = expectation(description: path)
        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error { result = .failure(error) }
            else if let status = (response as? HTTPURLResponse)?.statusCode, !(200..<300).contains(status) {
                result = .failure(NSError(domain: "backend", code: status,
                                          userInfo: [NSLocalizedDescriptionKey: String(decoding: data ?? Data(), as: UTF8.self)]))
            } else { result = .success(data ?? Data()) }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 30)
        return (try JSONSerialization.jsonObject(with: result.get()) as? [String: Any]) ?? [:]
    }

    private func signInThroughAPI(_ email: String) throws -> String {
        let sent = codes(for: email).count
        _ = try call("auth/email/request-code", body: ["email": email])
        let code = try XCTUnwrap(waitForCode(email, after: sent), "no sign-in code for \(email)")
        return try XCTUnwrap(call("auth/email/verify-code", body: ["email": email, "code": code])["token"] as? String)
    }

    private func createTeam(token: String, name: String) throws -> String {
        let team = try XCTUnwrap(call("teams", token: token, body: ["name": name])["team"] as? [String: Any])
        return try XCTUnwrap(team["id"] as? String)
    }

    private func invite(token: String, teamId: String, email: String) throws {
        _ = try call("teams/\(teamId)/invitations", token: token, body: ["inviteeEmail": email, "role": "EDITOR"])
    }
}
