import XCTest

/// A teamless account with invitations answers them from Home: the bar opens the list, Accept joins
/// the team and Reject declines, one answered elsewhere just leaves the list, and each card says what
/// its role does in one sentence, with a link to the roles docs. Uses a copy of the fixture, rewritten while the app
/// runs: the app reads it again on every request.
final class TeamInvitationsUITests: XCTestCase {
    private var live: URL!
    private var responses: [String: Any] = [:]
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/team-invitations-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "team-invitations-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testAcceptJoinsTheTeamAndRejectDeclines() throws {
        launch()
        let bar = app.buttons["invitations.banner"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "No invitations bar on Home")
        bar.tap()
        XCTAssertTrue(app.staticTexts["Pied Piper"].waitForExistence(timeout: 5), "The invitation is not listed")
        XCTAssertTrue(app.staticTexts["Hooli"].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Editor'")).firstMatch.exists, "No role line on the card")

        // Accepting reads the teams again, which now include the one joined.
        try respond("GET /teams", ["teams": [["id": "t1", "name": "Pied Piper", "isOwner": false, "role": "EDITOR"]]])
        try respond("GET /invitations", ["invitations": [pending("i2", "t2", "Hooli"), pending("gone", "t3", "Raviga")]])
        app.buttons.matching(identifier: "Accept").firstMatch.tap()
        XCTAssertTrue(waitForCount("Accept", 2), "The accepted invitation is still listed")

        try respond("GET /invitations", ["invitations": [pending("gone", "t3", "Raviga")]])
        app.buttons.matching(identifier: "Reject").firstMatch.tap()
        XCTAssertTrue(waitForNo(app.staticTexts["Hooli"]), "The rejected invitation is still listed")
    }

    func testAnInvitationAnsweredElsewhereLeavesTheList() throws {
        launch()
        app.buttons["invitations.banner"].tap()
        XCTAssertTrue(app.staticTexts["Raviga"].waitForExistence(timeout: 5))
        // The third row is the one the fixture answers with 404 invitation_not_found.
        app.buttons.matching(identifier: "Accept").element(boundBy: 2).tap()
        XCTAssertTrue(waitForNo(app.staticTexts["Raviga"]), "An answered invitation stayed")
        XCTAssertTrue(app.staticTexts["Pied Piper"].exists, "The other invitations went too")
    }

    func testReturningAfterTheLastInvitationWasWithdrawnDismissesTheSheet() throws {
        launch()
        let banner = app.buttons["invitations.banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        banner.tap()
        let sheet = app.navigationBars["Team invitations"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        try respond("GET /invitations", ["invitations": []])
        app.activate()
        XCTAssertTrue(waitForNo(sheet))
        XCTAssertFalse(banner.exists)
    }

    func testAnInvitationSaysWhatItsRoleDoesInOneSentence() throws {
        launch()
        app.buttons["invitations.banner"].tap()
        XCTAssertTrue(app.staticTexts["Pied Piper"].waitForExistence(timeout: 5))
        // Pied Piper invites as an Editor and Hooli as a Viewer; each card says what its role does in one sentence.
        XCTAssertTrue(summary("Edits the team’s shared work").exists, "No Editor summary on the card")
        XCTAssertTrue(summary("Sees the team’s work").exists, "No Viewer summary on the card")
        XCTAssertTrue(row("role-learn-more").exists, "No link to what each role can do")
        XCTAssertFalse(row("can.use-credentials").exists, "A card still lists what its role can do")
    }

    func testScreenshotsInLightAndDark() throws {
        defer { XCUIDevice.shared.appearance = .light }
        for style in ["Light", "Dark"] {
            XCUIDevice.shared.appearance = style == "Dark" ? .dark : .light
            launch()
            XCTAssertTrue(app.buttons["invitations.banner"].waitForExistence(timeout: 10))
            shot("home-bar-\(style)")
            app.buttons["invitations.banner"].tap()
            XCTAssertTrue(app.staticTexts["Pied Piper"].waitForExistence(timeout: 5))
            shot("invitations-sheet-\(style)")
            app.buttons["Close"].tap()
            app.buttons["Set up a team"].tap()
            XCTAssertTrue(app.staticTexts["Pied Piper"].waitForExistence(timeout: 5), "The setup sheet lists no invitation")
            shot("setup-sheet-\(style)")
            app.terminate()
        }
    }

    private func launch() {
        try? write()
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-preview-home", "-preview-no-push", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
    }

    /// The first card's role summary that starts with `text`.
    private func summary(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func row(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func pending(_ id: String, _ team: String, _ name: String) -> [String: Any] {
        ["id": id, "teamId": team, "team": ["id": team, "name": name], "role": "EDITOR", "invitedAt": "2026-12-01T09:00:00.000Z"]
    }

    private func respond(_ key: String, _ body: [String: Any], status: Int = 200) throws {
        responses[key] = ["status": status, "body": body]
        try write()
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    private func waitForCount(_ label: String, _ count: Int, timeout: TimeInterval = 5) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while app.buttons.matching(identifier: label).count != count, Date() < end { usleep(200_000) }
        return app.buttons.matching(identifier: label).count == count
    }

    private func waitForNo(_ element: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        return XCTWaiter().wait(for: [gone], timeout: timeout) == .completed
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
