import XCTest

/// An administrator opens the members from the team switcher, changes a role, removes a member, invites
/// by email and resends or cancels an invitation. A refusal is shown in words. Uses a copy of the
/// fixture, rewritten while the app runs: the app reads it again on every request.
final class TeamMembersUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private var live: URL!
    private var responses: [String: Any] = [:]
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/team-members-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "team-members-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testAdministratorManagesMembersAndInvitations() throws {
        launch()
        XCTAssertTrue(app.staticTexts["Selina Kyle"].exists)
        XCTAssertTrue(app.staticTexts["Bruce Wayne (you)"].exists, "The caller is not marked")
        XCTAssertTrue(app.staticTexts["alfred@pennyworth.example"].exists, "A pending invitation is not listed")
        XCTAssertFalse(app.staticTexts["old@accepted.example"].exists, "An answered invitation is listed")
        XCTAssertFalse(app.buttons["member-menu-507f1f77bcf86cd799439011"].exists, "The caller can change their own role")

        // Changing a role refused by the backend says why, in words.
        app.buttons["member-menu-m3"].tap()
        app.buttons["Administrator"].tap()
        XCTAssertTrue(app.staticTexts["The owner's role can't be changed."].waitForExistence(timeout: 5))

        // Removing asks first, then reads the list again without the person.
        app.buttons["member-menu-m2"].tap()
        app.buttons["Remove from team"].tap()
        try respond("GET /teams/\(team)/members", ["members": [member("507f1f77bcf86cd799439011", "Bruce Wayne", "ADMINISTRATOR"), member("m3", "Dick Grayson", "VIEWER")]])
        app.buttons["Remove Selina Kyle"].tap()
        XCTAssertTrue(waitForNo(app.staticTexts["Selina Kyle"]), "The removed member is still listed")

        // Resending too soon is told; cancelling asks first.
        app.buttons["resend-v2"].tap()
        XCTAssertTrue(app.staticTexts["This invitation was just sent. Try again in a few minutes."].waitForExistence(timeout: 5))
        try respond("GET /teams/\(team)/invitations", ["invitations": [["id": "v2", "inviteeEmail": "lucius@fox.example", "role": "VIEWER"]]])
        app.buttons["cancel-v1"].tap()
        app.buttons["Cancel invitation"].tap()
        XCTAssertTrue(waitForNo(app.staticTexts["alfred@pennyworth.example"]), "The cancelled invitation is still listed")

        // Inviting needs an address, then says it went out.
        XCTAssertFalse(app.buttons["send-invitation"].isEnabled)
        let field = app.textFields["invite-email"]
        field.tap()
        field.typeText("barbara@gordon.example")
        app.buttons["send-invitation"].tap()
        XCTAssertTrue(app.staticTexts["Invitation sent to barbara@gordon.example."].waitForExistence(timeout: 5))

        // An invitation whose email did not go out says so instead.
        try respond("POST /teams/\(team)/invitations", ["invitation": ["id": "v5"], "emailSent": false])
        field.tap()
        field.typeText("oracle@gordon.example")
        app.buttons["send-invitation"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'could not be sent'")).firstMatch.waitForExistence(timeout: 5))
    }

    func testCannotDismissWhileLeaving() throws {
        launch()
        try respond("POST /teams/\(team)/leave", [:], status: 204, delayMs: 6000)
        app.buttons["leave-team"].tap()
        app.buttons.matching(identifier: "Leave team").allElementsBoundByIndex.last?.tap()
        let bar = app.navigationBars["Team members"]
        let close = bar.buttons["Close"]
        XCTAssertTrue(close.waitForExistence(timeout: 2))
        XCTAssertFalse(close.isEnabled, "Closing early would reload teams before the leave request finishes")
        bar.swipeDown()
        XCTAssertTrue(bar.exists, "The sheet dismissed while leaving")
        XCTAssertTrue(bar.waitForNonExistence(timeout: 8), "The sheet stayed after leaving")
    }

    func testCanDismissAfterLeaveRefused() throws {
        launch()
        try respond("POST /teams/\(team)/leave", [
            "error": ["code": "cannot_leave_as_last_admin", "message": "Last admin"]
        ], status: 409)
        app.buttons["leave-team"].tap()
        app.buttons.matching(identifier: "Leave team").allElementsBoundByIndex.last?.tap()
        XCTAssertTrue(app.staticTexts["You're the only administrator. Make someone else an administrator first."].waitForExistence(timeout: 5))
        let bar = app.navigationBars["Team members"]
        bar.buttons["Close"].tap()
        XCTAssertTrue(bar.waitForNonExistence(timeout: 3))
    }

    func testLeavingTheTeamClosesTheSheet() throws {
        launch()
        try respond("GET /teams", ["teams": [
            ["id": "64b5f1c2e4b0a1d2c3e4f5a7", "name": "Other", "isOwner": false, "role": "VIEWER"]
        ]], delayMs: 6000)
        app.buttons["leave-team"].tap()
        // The row is behind the dialog's own button, which is the last one with this name.
        app.buttons.matching(identifier: "Leave team").allElementsBoundByIndex.last?.tap()
        XCTAssertTrue(app.navigationBars["Team members"].waitForNonExistence(timeout: 2), "The sheet stayed after leaving")
    }

    func testInviteKeepsEditsWhileSending() throws {
        launch()
        try respond("POST /teams/\(team)/invitations", [
            "invitation": ["id": "v5"], "emailSent": true
        ], delayMs: 4000)
        let field = app.textFields["invite-email"]
        field.tap()
        field.typeText("barbara@gordon.example")
        app.buttons["send-invitation"].tap()
        field.tap()
        field.typeText(".org")
        XCTAssertEqual(field.value as? String, "barbara@gordon.example.org")
        XCTAssertTrue(app.staticTexts["Invitation sent to barbara@gordon.example."].waitForExistence(timeout: 6))
        XCTAssertEqual(field.value as? String, "barbara@gordon.example.org")
    }

    func testScreenshotsInLightAndDark() throws {
        defer { XCUIDevice.shared.appearance = .light }
        for style in ["Light", "Dark"] {
            XCUIDevice.shared.appearance = style == "Dark" ? .dark : .light
            sleep(2)
            launch()
            shot("members-\(style)")
            app.swipeUp()
            shot("members-scrolled-\(style)")
            app.terminate()
        }
    }

    /// Opens the members from the switcher.
    private func launch() {
        try? write()
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-preview-home", "-preview-no-push", "-page", "chats"] + (XCUIDevice.shared.appearance == .dark ? ["-AppleInterfaceStyle", "Dark"] : [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        XCTAssertTrue(app.buttons["Switch team"].waitForExistence(timeout: 10))
        app.buttons["Switch team"].tap()
        XCTAssertTrue(app.buttons["team-members"].waitForExistence(timeout: 5))
        app.buttons["team-members"].tap()
        XCTAssertTrue(app.staticTexts["Bruce Wayne (you)"].waitForExistence(timeout: 5), "The members are not listed")
    }

    private func member(_ id: String, _ name: String, _ role: String) -> [String: Any] {
        ["id": id, "name": name, "email": "\(id)@example.com", "username": id, "role": role]
    }

    private func respond(_ key: String, _ body: [String: Any], status: Int = 200, delayMs: Int = 0) throws {
        responses[key] = ["status": status, "body": body, "delayMs": delayMs]
        try write()
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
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
