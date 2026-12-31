import XCTest

/// An iPad that is not in the Vault yet is offered to add "this iPad", not "this iPhone" (#6901),
/// and the tour's computer page and InstaBox panel say "your iPad", not "your phone".
final class DeviceWordingUITests: XCTestCase {
    func testVaultNamesTheCurrentDevice() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /vault/devices"] = ["status": 200, "body": ["devices": []]]
        responses["GET /vault/items"] = ["status": 200, "body": ["items": []]]
        let live = URL.temporaryDirectory.appending(path: "device-wording-\(UUID()).json")
        try JSONSerialization.data(withJSONObject: responses).write(to: live)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-saved-account", "-preview-no-push", "-page", "chats",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let account = app.buttons["Account"].firstMatch
        XCTAssertTrue(account.waitForExistence(timeout: 15))
        account.tap()
        let vault = app.buttons["Vault"].firstMatch
        // The account page grew a team section (#7882), so Vault is below the fold,
        // and a List does not build rows that are off screen: scroll before looking.
        XCTAssertTrue(app.buttons["account.current"].waitForExistence(timeout: 5))
        for _ in 0..<5 where !vault.isHittable { app.swipeUp() }
        XCTAssertTrue(vault.isHittable, "Vault is not reachable on the account page")
        vault.tap()

        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let expected = isPad ? "Add this iPad to your Vault" : "Add this iPhone to your Vault"
        let other = isPad ? "Add this iPhone to your Vault" : "Add this iPad to your Vault"
        XCTAssertTrue(app.buttons[expected].waitForExistence(timeout: 10), "Expected “\(expected)”")
        XCTAssertFalse(app.buttons[other].exists)

        snap("vault")
    }

    func testTheTourNamesTheCurrentDevice() {
        continueAfterFailure = false
        openTour(page: 1)
        expectLockedWording()
        snap("tour-computer")
    }

    func testTheInstaBoxPanelNamesTheCurrentDevice() {
        continueAfterFailure = false
        let app = openTour(page: 4)
        let link = app.links["InstaBox"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 15), "The claim page has no InstaBox link")
        link.tap()
        let panel = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'InstaBox runs computers'")).firstMatch
        XCTAssertTrue(panel.waitForExistence(timeout: 5), "The InstaBox panel did not open")
        XCTAssertFalse(app.buttons["Visit instabox.sh"].exists, "The panel links to a website")
        expectLockedWording()
        snap("instabox-panel")
    }

    @discardableResult
    private func openTour(page: Int) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-cloud-tour", "-cloudTourPage", "\(page)", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    private func expectLockedWording() {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let text = XCUIApplication().staticTexts.matching(NSPredicate(format: "label CONTAINS 'keep working when your'")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10), "No text on what happens when the device is locked")
        XCTAssertTrue(text.label.contains(isPad ? "your iPad is locked" : "your phone is locked"), text.label)
    }

    private func snap(_ name: String) {
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = "\(name)-\(UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone")"
        capture.lifetime = .keepAlways
        add(capture)
    }
}
