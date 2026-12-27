import XCTest

final class WhatsNewShotsTmpUITests: XCTestCase {
    private enum Feed { case posts, empty, broken }

    func testDefault() throws {
        let app = try launch(.posts)
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 20))
        expectation(for: NSPredicate(format: "value == 'New posts'"), evaluatedWith: account)
        waitForExpectations(timeout: 15)
        walk(app, account, "default")
    }

    func testLargeText() throws {
        let app = try launch(.posts, ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 20))
        walk(app, account, "large")
    }

    func testTraditionalChinese() throws {
        let app = try launch(.posts, ["-AppleLanguages", "(zh-Hant)", "-AppleLocale", "zh_TW"])
        let account = app.buttons["帳號"].firstMatch
        XCTAssertTrue(account.waitForExistence(timeout: 20))
        walk(app, account, "zh-TW")
    }

    func testPictures() throws {
        for (name, color) in [("dark", UIColor(white: 0.08, alpha: 1)), ("light", UIColor(white: 0.96, alpha: 1))] {
            let picture = URL.temporaryDirectory.appending(path: "picture-\(name)-\(UUID()).png")
            let image = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 200)).image { color.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 200, height: 200)) }
            try XCTUnwrap(image.pngData()).write(to: picture)
            let app = try launch(.posts, picture: picture)
            XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 20))
            sleep(3)
            shot("picture-\(name)-home")
            app.terminate()
        }
    }

    /// The published article, over the network, in the app itself.
    func testArticle() throws {
        let app = try launch(.posts, article: true)
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 20))
        app.buttons["Account"].tap()
        open(app)
        let row = app.buttons.matching(identifier: "whats-new.row").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        var notes: [String] = [], shown = false
        for attempt in 1...3 where !shown {
            let started = Date()
            let text = app.webViews.staticTexts.firstMatch, retry = app.buttons["Try again"]
            while Date().timeIntervalSince(started) < 25 {
                if text.exists { shown = true; break }
                if retry.exists { break }
                usleep(200_000)
            }
            notes.append("attempt \(attempt): \(shown ? "shown" : "not shown") after \(Date().timeIntervalSince(started)) s")
            if !shown { shot("article-failed-\(attempt)"); if retry.exists { retry.tap() } }
        }
        let log = XCTAttachment(string: notes.joined(separator: "\n"))
        log.name = "article-times"; log.lifetime = .keepAlways; add(log)
        print("ARTICLE \(notes)")
        XCTAssertTrue(shown)
        sleep(2)
        shot("article")
        // Past the app's own 12 seconds, the article must still be there.
        sleep(13)
        XCTAssertFalse(app.buttons["Try again"].exists)
        shot("article-later")
    }

    func testEmptyAndError() throws {
        for (feed, name) in [(Feed.empty, "empty"), (.broken, "error")] {
            let app = try launch(feed)
            XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 20))
            app.buttons["Account"].tap()
            open(app)
            sleep(3)
            shot("\(name)-list")
            app.terminate()
        }
    }

    private func walk(_ app: XCUIApplication, _ account: XCUIElement, _ name: String) {
        sleep(2)
        shot("\(name)-home")
        account.tap()
        XCTAssertTrue(app.buttons["account.whats-new"].waitForExistence(timeout: 10))
        sleep(1)
        shot("\(name)-account")
        open(app)
        XCTAssertTrue(app.buttons.matching(identifier: "whats-new.row").firstMatch.waitForExistence(timeout: 10))
        sleep(1)
        shot("\(name)-list")
    }

    private func open(_ app: XCUIApplication) {
        let row = app.buttons["account.whats-new"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        for _ in 0..<4 where !row.isHittable { app.swipeUp() }
        row.tap()
    }

    private func launch(_ feed: Feed, _ extra: [String] = [], picture: URL? = nil, article: Bool = false) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let entries = (article ? [("bot-templates", "Start a Bot from a template"), ("a-new-look-for-desktop", "A new look for Nuphos Desktop")]
            : [("bots", "Share a Bot with your team"), ("boards", "Boards your whole team can edit"), ("voice", "Talk to a Bot")]).map {
            ["slug": $0.0, "title": $0.1, "summary": "What changed, on which apps, and how to try it.", "date": "2026-12-20",
             "url": "https://nuphos.ai/changelog/\($0.0)"]
        }
        switch feed {
        case .posts: responses["GET /changelog/feed.json"] = ["status": 200, "body": ["version": 1, "entries": entries]]
        case .empty: responses["GET /changelog/feed.json"] = ["status": 200, "body": ["version": 1, "entries": [Any]()]]
        case .broken: responses["GET /changelog/feed.json"] = ["status": 500, "body": [String: Any]()]
        }
        let live = URL.temporaryDirectory.appending(path: "whats-new-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        let app = XCUIApplication()
        // An empty saved feed, so an earlier launch's copy is not shown.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-preview-whats-new", "-whatsNewFeed", "none",
                               "-whatsNewFetchedAt", "0", "-whatsNewSeenSlug", "none"] + extra
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        if let picture { app.launchEnvironment["SHOT_AVATAR"] = picture.path }
        app.launch()
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        if alert.waitForExistence(timeout: 4) { alert.buttons.element(boundBy: alert.buttons.count - 1).tap() }
        return app
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}
