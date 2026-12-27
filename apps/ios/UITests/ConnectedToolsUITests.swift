import XCTest

/// Account → Devices & AI tools on offline fixtures: the AI tools connected over MCP.
final class ConnectedToolsUITests: XCTestCase {
    private func open(_ fixture: String) -> XCUIApplication {
        let path = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(fixture)-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": path.path]
        app.launch()
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 15))
        app.buttons["Account"].tap()
        let row = app.buttons["Devices & AI tools"]
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 5))
        for _ in 0..<6 where !row.isHittable { app.swipeUp() }
        row.tap()
        XCTAssertTrue(app.navigationBars["Devices & AI tools"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Sign out all other devices"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Connected AI tools stay connected."].exists)
        return app
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<6 where !(element.exists && element.isHittable) { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }

    /// The Disconnect button of the nth tool, most recently used first.
    private func disconnect(_ index: Int, in app: XCUIApplication) {
        let button = app.buttons.matching(NSPredicate(format: "label == 'Disconnect'")).element(boundBy: index)
        reveal(button, in: app)
        button.tap()
    }

    func testListsToolsAndOneThatAlreadyEndedIsNoError() {
        let app = open("connected-tools")
        capture("Devices and tools")
        reveal(app.staticTexts["Cursor"], in: app)
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == 'Claude Code'")).count, 2)
        XCTAssertTrue(app.staticTexts["chatgpt.com"].exists)
        XCTAssertTrue(app.staticTexts["Connection date unknown"].exists)
        capture("Connected tools")

        disconnect(2, in: app)
        XCTAssertTrue(app.staticTexts["Disconnect ChatGPT?"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Anything the tool already created stays.'")).firstMatch.exists)
        XCUIDevice.shared.appearance = .light
        Thread.sleep(forTimeInterval: 2)
        capture("Confirm disconnect light")
        XCUIDevice.shared.appearance = .dark
        Thread.sleep(forTimeInterval: 2)
        capture("Confirm disconnect dark")
        app.buttons.matching(NSPredicate(format: "label == 'Disconnect'")).allElementsBoundByIndex.last!.tap()
        // The backend answers 404, which is what was asked for: no error, unlike the test below.
        // The offline list still names the tool when it is read again, so its row is not checked.
        XCTAssertFalse(app.staticTexts["Couldn’t disconnect ChatGPT. Try again."].waitForExistence(timeout: 2))
    }

    func testAFailedDisconnectSaysSoAndKeepsTheTool() {
        let app = open("connected-tools")
        disconnect(0, in: app)
        XCTAssertTrue(app.staticTexts["Disconnect Claude Code?"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label == 'Disconnect'")).allElementsBoundByIndex.last!.tap()
        let error = app.staticTexts["Couldn’t disconnect Claude Code. Try again."]
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == 'Claude Code'")).count, 2)
        // It is under the list, which only builds what is near the screen.
        reveal(error, in: app)
        capture("Disconnect failed")
    }

    func testNoConnectedTools() {
        let app = open("connected-tools-empty")
        reveal(app.staticTexts["No connected AI tools"], in: app)
        capture("No connected tools")
    }

    func testAListThatDidNotLoadOffersRetry() {
        let app = open("connected-tools-failed")
        reveal(app.staticTexts["Couldn’t load your connected AI tools."], in: app)
        XCTAssertTrue(app.buttons["Retry"].exists)
        capture("Tools did not load")
    }

    func testSigningOutOtherDevicesSaysToolsStay() {
        let app = open("connected-tools")
        app.buttons["Sign out all other devices"].tap()
        XCTAssertTrue(app.staticTexts["Every device except this one will need to sign in again. Connected AI tools stay connected."].waitForExistence(timeout: 5))
        capture("Confirm sign out others")
    }
}
