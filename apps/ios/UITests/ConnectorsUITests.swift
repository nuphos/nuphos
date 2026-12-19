import XCTest

/// The Connectors catalog (#6415, #6414) against `tests/fixtures/connectors-responses.json`: ada has two
/// GitHub accounts and Gmail, the team has one Grafana, so "4 connected". The same team is opened
/// as an administrator and as a member.
final class ConnectorsUITests: XCTestCase {
    private static let memberHint = "A team administrator can connect cloud accounts and integrations."

    override func setUp() {
        continueAfterFailure = false
    }

    func testChipFiltersAndASecondTapGoesBackToAll() throws {
        let app = try launch(administrator: true)
        let all = app.buttons["connector-chip-all"]
        let email = app.buttons["connector-chip-email"]
        XCTAssertTrue(all.isSelected)
        XCTAssertTrue(app.staticTexts["Infrastructure"].exists)

        chipOpen(app, "email")
        XCTAssertTrue(email.isSelected)
        XCTAssertFalse(all.isSelected)
        XCTAssertTrue(app.staticTexts["Gmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Outlook"].exists)
        XCTAssertFalse(app.staticTexts["Infrastructure"].exists)
        XCTAssertFalse(app.staticTexts["AWS"].exists)

        chipOpen(app, "email")
        XCTAssertTrue(all.isSelected)
        XCTAssertFalse(email.isSelected)
        XCTAssertTrue(app.staticTexts["Infrastructure"].waitForExistence(timeout: 5))
    }

    func testSearchNarrowsTheCatalog() throws {
        let app = try launch(administrator: true)
        search(app, "drive")
        XCTAssertTrue(app.staticTexts["Google Drive"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["OneDrive"].exists)
        XCTAssertFalse(app.staticTexts["Gmail"].exists)
        XCTAssertFalse(app.staticTexts["Grafana"].exists)

        search(app, "sheets")
        XCTAssertTrue(app.staticTexts["Google Sheets"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Google Drive"].exists)
    }

    /// An administrator connects a team connector from its row; a member is told who can, and
    /// still connects their own accounts.
    func testOnlyAnAdministratorGetsATeamConnectCapsule() throws {
        let admin = try launch(administrator: true)
        chipOpen(admin, "observability")
        XCTAssertTrue(admin.buttons["connector-connect-team-sentry"].waitForExistence(timeout: 5))
        XCTAssertTrue(admin.staticTexts["Northwind Grafana"].exists)
        XCTAssertFalse(admin.staticTexts[Self.memberHint].exists)
        admin.terminate()

        let member = try launch(administrator: false)
        chipOpen(member, "observability")
        XCTAssertTrue(member.staticTexts["Sentry"].waitForExistence(timeout: 5))
        XCTAssertFalse(member.buttons["connector-connect-team-sentry"].exists)
        XCTAssertTrue(member.staticTexts[Self.memberHint].exists)
        // Bound team connectors read the same for everyone.
        XCTAssertTrue(member.staticTexts["Northwind Grafana"].exists)

        chipOpen(member, "email")
        XCTAssertTrue(member.buttons["connector-connect-personal-outlook"].waitForExistence(timeout: 5))
    }

    func testConnectedCountOpensConnections() throws {
        let app = try launch(administrator: false)
        let connected = app.buttons["connectors-connected"]
        XCTAssertTrue(connected.label.contains("4 connected"), "got \(connected.label)")
        connected.tap()
        XCTAssertTrue(app.navigationBars["Connections"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["ada-work"].exists || app.staticTexts["GitHub"].exists)
        // Shared with the team sits below every one of the member's own providers.
        XCTAssertTrue(scrollTo(app, "Northwind Grafana"), "no Northwind Grafana under Shared with the team")
    }

    /// The screens the visual review reads: a selected chip, a search, and a member on a team
    /// connector's page. The simulator's appearance picks light or dark; run once in each.
    func testCapturesTheReviewScreens() throws {
        let admin = try launch(administrator: true)
        shot("catalog-admin")
        chipOpen(admin, "observability")
        XCTAssertTrue(admin.buttons["connector-connect-team-sentry"].waitForExistence(timeout: 5))
        shot("chip-observability-admin")
        admin.terminate()

        let member = try launch(administrator: false)
        chipOpen(member, "observability")
        XCTAssertTrue(member.staticTexts["Sentry"].waitForExistence(timeout: 5))
        shot("chip-observability-member")
        chipOpen(member, "observability")
        search(member, "google")
        XCTAssertTrue(member.staticTexts["Google Slides"].waitForExistence(timeout: 5))
        // Return dismisses the keyboard so the results are on screen.
        member.searchFields["Search connectors"].typeText("\n")
        shot("search-google-member")
        member.terminate()

        let page = try launch(administrator: false)
        chipOpen(page, "observability")
        let sentry = page.staticTexts["Sentry"]
        XCTAssertTrue(sentry.waitForExistence(timeout: 5))
        sentry.tap()
        XCTAssertTrue(page.navigationBars["Sentry"].waitForExistence(timeout: 5))
        shot("team-page-member")
        page.terminate()
    }

    private func launch(administrator: Bool) throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "tests/fixtures")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "channel-responses.json"))) as? [String: Any])
        let connectors = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "connectors-responses.json"))) as? [String: Any])
        responses.merge(connectors) { _, new in new }
        if !administrator {
            responses["GET /teams"] = ["status": 200, "body": ["teams": [
                ["id": "64b5f1c2e4b0a1d2c3e4f5a6", "name": "Preview workspace", "isOwner": false, "role": "MEMBER"],
            ]]]
        }
        let live = URL.temporaryDirectory.appending(path: "connectors-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "connectors"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        XCTAssertTrue(app.buttons["connectors-connected"].waitForExistence(timeout: 15), "Connectors did not load")
        return app
    }

    /// Narrows the catalog to one category. The chips scroll sideways on their own row: drag that row
    /// about 30% of the width at a time until the chip's frame is on screen, as the E2E run does.
    private func chipOpen(_ app: XCUIApplication, _ category: String) {
        let chip = app.buttons["connector-chip-\(category)"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5), "no \(category) chip")
        let width = app.windows.firstMatch.frame.width
        for _ in 0..<12 {
            let frame = chip.frame
            if frame.minX >= 0 && frame.maxX <= width { break }
            let y = frame.midY
            let left = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: width * 0.35, dy: y))
            let right = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: width * 0.65, dy: y))
            if frame.maxX > width { right.press(forDuration: 0.05, thenDragTo: left) } else { left.press(forDuration: 0.05, thenDragTo: right) }
        }
        chip.tap()
    }

    /// Swipes up until the element is on screen; a List only lays out the rows near the screen.
    private func scrollTo(_ app: XCUIApplication, _ id: String) -> Bool {
        let element = app.descendants(matching: .any)[id].firstMatch
        for _ in 0..<8 {
            if element.exists && element.isHittable { return true }
            app.swipeUp()
        }
        return element.exists
    }

    private func search(_ app: XCUIApplication, _ text: String) {
        let field = app.searchFields["Search connectors"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        if let current = field.value as? String, !current.isEmpty, current != "Search connectors" {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        field.typeText(text)
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
