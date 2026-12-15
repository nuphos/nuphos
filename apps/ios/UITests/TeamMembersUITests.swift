import XCTest

/// An administrator opens the members from the team switcher, changes a role, removes a member, invites
/// by email from its own sheet and resends or cancels an invitation from its menu or by swiping. A refusal
/// is shown in words. Uses a copy of the fixture, rewritten while the app runs: the app reads it again on
/// every request.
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

        // Changing a role asks first, with what the role can do; a refusal by the backend says why, in words.
        app.buttons["member-menu-m3"].tap()
        app.buttons["Administrator"].tap()
        XCTAssertTrue(text("Change Dick Grayson to Administrator?").waitForExistence(timeout: 5), "The role changed without asking")
        XCTAssertTrue(text("Everything an Editor can do").exists, "The confirmation doesn't say what an Administrator can do")
        app.buttons["Administrator"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["The owner's role can't be changed."].waitForExistence(timeout: 5))

        // Removing asks first, then reads the list again without the person.
        app.buttons["member-menu-m2"].tap()
        app.buttons["Remove from team"].tap()
        try respond("GET /teams/\(team)/members", ["members": [member("507f1f77bcf86cd799439011", "Bruce Wayne", "ADMINISTRATOR"), member("m3", "Dick Grayson", "VIEWER")]])
        app.buttons["Remove Selina Kyle"].tap()
        XCTAssertTrue(waitForNo(app.staticTexts["Selina Kyle"]), "The removed member is still listed")

        // Resending too soon is told, from the row's menu; cancelling, swiped, asks first.
        app.buttons["invitation-menu-v2"].tap()
        app.buttons["Resend"].tap()
        XCTAssertTrue(app.staticTexts["This invitation was just sent. Try again in a few minutes."].waitForExistence(timeout: 5))
        try respond("GET /teams/\(team)/invitations", ["invitations": [["id": "v2", "inviteeEmail": "lucius@fox.example", "role": "VIEWER"]]])
        app.staticTexts["alfred@pennyworth.example"].swipeLeft()
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Cancel invitation"].tap()
        XCTAssertTrue(waitForNo(app.staticTexts["alfred@pennyworth.example"]), "The cancelled invitation is still listed")

        // Inviting needs an address, then says it went out.
        let field = openInvite()
        XCTAssertFalse(app.buttons["send-invitation"].isEnabled)
        field.typeText("barbara")
        XCTAssertFalse(app.buttons["send-invitation"].isEnabled, "An address without a domain can be sent")
        field.typeText("@gordon.example")
        app.buttons["send-invitation"].tap()
        XCTAssertTrue(app.staticTexts["Invitation sent to barbara@gordon.example."].waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["Invite by email"].exists, "The sheet stayed after sending")

        // An invitation whose email did not go out says so instead.
        try respond("POST /teams/\(team)/invitations", ["invitation": ["id": "v5"], "emailSent": false])
        openInvite().typeText("oracle@gordon.example\n")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'could not be sent'")).firstMatch.waitForExistence(timeout: 5))
    }

    func testCannotDismissWhileLeaving() throws {
        launch()
        try respond("POST /teams/\(team)/leave", [:], status: 204, delayMs: 6000)
        app.buttons["leave-team"].tap()
        app.buttons.matching(identifier: "Leave team").allElementsBoundByIndex.last?.tap()
        let bar = app.navigationBars["Team members"]
        let close = bar.buttons["Done"]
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
        bar.buttons["Done"].tap()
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

    func testInviteSheetWaitsForTheServer() throws {
        launch()
        // A refusal shows in the sheet, which stays with the address.
        try respond("POST /teams/\(team)/invitations", [
            "error": ["code": "invitation_already_exists", "message": "Exists"]
        ], status: 409)
        let field = openInvite()
        field.typeText("alfred@pennyworth.example")
        app.buttons["send-invitation"].tap()
        XCTAssertTrue(app.staticTexts["That email already has a pending invitation."].waitForExistence(timeout: 5))
        let bar = app.navigationBars["Invite by email"]
        XCTAssertTrue(bar.exists, "The sheet closed after a refusal")

        // While the server answers, nothing can be edited and the sheet cannot be closed.
        try respond("POST /teams/\(team)/invitations", ["invitation": ["id": "v5"], "emailSent": true], delayMs: 8000)
        app.buttons["send-invitation"].tap()
        XCTAssertFalse(bar.buttons["Cancel"].isEnabled, "Cancelling early would hide the answer")
        XCTAssertFalse(field.isEnabled, "The address can change while it is sent")
        bar.swipeDown()
        XCTAssertTrue(bar.exists, "The sheet dismissed while sending")
        XCTAssertTrue(bar.waitForNonExistence(timeout: 10), "The sheet stayed after sending")
        XCTAssertTrue(app.staticTexts["Invitation sent to alfred@pennyworth.example."].exists)
    }

    func testTheInviteSheetAndRoleChangeSayWhatEachRoleCanDo() throws {
        launch()
        // The sheet starts on Editor and shows its summary in one line, closed.
        _ = openInvite()
        let editor = summary("Edits the team’s shared work")
        XCTAssertTrue(editor.waitForExistence(timeout: 5), "The invite sheet doesn't say what an Editor can do")
        XCTAssertFalse(row("can.use-credentials").exists, "The list shows before the summary is opened")
        editor.tap()
        XCTAssertTrue(row("can.use-credentials").waitForExistence(timeout: 5), "Editor's list lacks the credentials row")
        XCTAssertTrue(row("cannot.manage-members").exists, "Editor's list doesn't say it can't manage members")

        // Choosing Viewer changes the summary and the list.
        app.buttons["Role, Editor"].tap()
        app.buttons["Viewer"].tap()
        XCTAssertTrue(summary("Sees the team’s work").waitForExistence(timeout: 5), "The summary didn't follow the chosen role")
        XCTAssertTrue(row("cannot.use-credentials").waitForExistence(timeout: 5), "Viewer's list doesn't say it can't use credentials")
        XCTAssertTrue(row("can.query-databases").exists, "Viewer's list lacks read-only queries")
        app.navigationBars["Invite by email"].buttons["Cancel"].tap()

        // Picking another role for a member asks first and says in full what that role can do; tapping away keeps the old one.
        app.buttons["member-menu-m3"].tap()
        app.buttons["Editor"].tap()
        XCTAssertTrue(text("Change Dick Grayson to Editor?").waitForExistence(timeout: 5), "The role changed without asking")
        XCTAssertTrue(text("Edits the team’s shared work and uses its credentials, but can’t connect integrations or manage members.").exists,
                      "The confirmation doesn't say what an Editor can do")
        dismissPopover()
        XCTAssertTrue(waitForNo(text("Change Dick Grayson to Editor?")), "The confirmation stays after cancelling")
        XCTAssertEqual(app.buttons["member-menu-m3"].label, "Dick Grayson, Viewer", "Cancelling changed the role")
    }

    func testScreenshotsInLightAndDark() throws {
        defer { XCUIDevice.shared.appearance = .light }
        for style in ["Light", "Dark"] {
            XCUIDevice.shared.appearance = style == "Dark" ? .dark : .light
            sleep(2)
            launch()
            shot("members-\(style)")
            app.buttons["member-menu-m2"].tap()
            shot("member-menu-\(style)")
            app.buttons["Editor"].tap()
            app.buttons["member-menu-m3"].tap()
            app.buttons["Editor"].tap()
            XCTAssertTrue(text("Change Dick Grayson to Editor?").waitForExistence(timeout: 5))
            shot("role-confirm-\(style)")
            dismissPopover()
            XCTAssertTrue(waitForNo(text("Change Dick Grayson to Editor?")))
            app.staticTexts["alfred@pennyworth.example"].swipeLeft()
            shot("invitation-swipe-\(style)")
            app.staticTexts["Selina Kyle"].tap()
            app.buttons["invitation-menu-v1"].tap()
            shot("invitation-menu-\(style)")
            app.buttons["Resend"].tap()
            XCTAssertTrue(app.staticTexts["Invitation sent again to alfred@pennyworth.example."].waitForExistence(timeout: 5))
            openInvite().typeText("barbara@gordon.example")
            shot("invite-\(style)")
            summary("Edits the team’s shared work").tap()
            XCTAssertTrue(row("can.use-credentials").waitForExistence(timeout: 5))
            shot("invite-role-open-\(style)")
            app.terminate()
        }
    }

    /// Opens the members from Account's Team section.
    private func launch() {
        try? write()
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-preview-home", "-preview-no-push", "-page", "chats"] + (XCUIDevice.shared.appearance == .dark ? ["-AppleInterfaceStyle", "Dark"] : [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 10))
        app.buttons["Account"].tap()
        XCTAssertTrue(app.buttons["team-current"].waitForExistence(timeout: 5))
        app.buttons["team-current"].tap()
        XCTAssertTrue(app.buttons["team-members"].waitForExistence(timeout: 5))
        app.buttons["team-members"].tap()
        XCTAssertTrue(app.staticTexts["Bruce Wayne (you)"].waitForExistence(timeout: 5), "The members are not listed")
    }

    /// Opens the invitation sheet and returns its address field, ready to type into.
    private func openInvite() -> XCUIElement {
        app.buttons["invite-by-email"].tap()
        let field = app.textFields["invite-email"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        if !(field.value(forKey: "hasKeyboardFocus") as? Bool ?? false) { field.tap() }
        return field
    }

    /// The role summary that starts with `text`, which opens onto the role's list.
    private func summary(_ text: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    /// A confirmation shows as a popover with no Cancel button; tapping outside it cancels.
    private func dismissPopover() {
        // The empty foot of the members sheet; the popover's own dismiss region covers it.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
    }

    private func row(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func text(_ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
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
