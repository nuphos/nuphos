import XCTest

final class WatchSettingsUITests: XCTestCase {
    func testOnlyWatchCanSelectAndTeamChangeTurnsOffSync() throws {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "tests/fixtures/channel-responses.json")
        var data = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        data["GET /teams"] = [
            "status": 200, "body": ["teams": [
                ["id": team, "name": "設計團隊", "role": "ADMINISTRATOR"],
                ["id": "other-team", "name": "檢查團隊", "role": "VIEWER"]
            ]]
        ]
        let path = URL.temporaryDirectory.appending(path: "watch-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: data).write(to: path)
        defer { try? FileManager.default.removeItem(at: path) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats", "-AppleLanguages", "(en)"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": path.path]
        app.launch()
        defer { app.terminate() }
        continueAfterFailure = false
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 18))
        app.buttons["Account"].tap()
        let settings = app.buttons["watch.settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 6))
        settings.tap()
        let buttons = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'watch.bot.'"))
        let enable = app.buttons["watch.enable"]
        XCTAssertTrue(enable.waitForExistence(timeout: 6))
        XCTAssertEqual(enable.label, "Enable sync")
        enable.tap()
        let unlink = app.buttons["watch.stop"]
        XCTAssertTrue(unlink.waitForExistence(timeout: 5))
        XCTAssertEqual(unlink.label, "Stop sync")
        XCTAssertEqual(buttons.count, 0)
        XCTAssertTrue(app.staticTexts["watch.chooseOnWatch"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["watch.unsupportedOrigin"].exists)
        let screen = XCTAttachment(screenshot: app.screenshot())
        screen.name = "Select on watch"
        screen.lifetime = .keepAlways
        add(screen)
        unlink.tap()
        XCTAssertTrue(enable.waitForExistence(timeout: 5))
        enable.tap()
        XCTAssertTrue(unlink.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["Close account"].tap()
        app.buttons["Switch team"].tap()
        let other = app.buttons["team-option-other-team"]
        let first = app.buttons["team-option-" + team]
        XCTAssertTrue(other.waitForExistence(timeout: 5))
        XCTAssertTrue(first.exists)
        XCTAssertNotEqual(first.isSelected, other.isSelected)
        let changed = other.isSelected ? first : other
        XCTAssertFalse(changed.isSelected)
        changed.tap()
        app.buttons["Account"].tap()
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.tap()
        XCTAssertTrue(enable.waitForExistence(timeout: 6))
        XCTAssertFalse(unlink.exists)
        XCTAssertFalse(buttons.firstMatch.exists)

    }
}
