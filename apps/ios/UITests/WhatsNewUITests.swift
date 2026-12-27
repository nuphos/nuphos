import XCTest

final class WhatsNewUITests: XCTestCase {
    func testUnreadDotLeadsToTheListAndGoesAway() throws {
        let app = try launch(offered: true)
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 15))
        expectation(for: NSPredicate(format: "value == 'New posts'"), evaluatedWith: account)
        waitForExpectations(timeout: 10)
        shot("home-unread")
        account.tap()
        let row = app.buttons["account.whats-new"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertEqual(row.label, "What's New, new posts")
        shot("account-unread")
        row.tap()
        let articles = app.buttons.matching(identifier: "whats-new.row")
        XCTAssertTrue(articles.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(articles.count, 3)
        XCTAssertTrue(articles.element(boundBy: 0).label.hasPrefix("New post"))
        XCTAssertFalse(articles.element(boundBy: 1).label.hasPrefix("New post"))
        shot("list")
        // A preview stays off the network, so the article shows that it couldn't load.
        articles.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Couldn't load this page"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Try again"].exists)
        shot("article-error")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(articles.firstMatch.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertEqual(row.label, "What's New")
    }

    func testSelfHostedAccountHasNeitherDotNorRow() throws {
        let app = try launch(offered: false)
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 15))
        let dot = expectation(for: NSPredicate(format: "value == 'New posts'"), evaluatedWith: account)
        dot.isInverted = true
        wait(for: [dot], timeout: 5)
        account.tap()
        XCTAssertTrue(app.buttons["account.current"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["account.whats-new"].exists)
    }

    private func launch(offered: Bool) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let entries = [("bots", "Share a Bot with your team"), ("boards", "Boards your whole team can edit"), ("voice", "Talk to a Bot")].map {
            ["slug": $0.0, "title": $0.1, "summary": "What changed, on which apps, and how to try it.", "date": "2026-12-20",
             "url": "https://nuphos.ai/changelog/\($0.0)"]
        }
        responses["GET /changelog/feed.json"] = ["status": 200, "body": ["version": 1, "entries": entries]]
        let live = URL.temporaryDirectory.appending(path: "whats-new-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        let app = XCUIApplication()
        // The saved state of an earlier run is read as if this were the first.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-whatsNewFetchedAt", "0", "-whatsNewSeenSlug", "none"]
            + (offered ? ["-preview-whats-new"] : [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
