import XCTest

/// An iPad that is not in the Vault yet is offered to add "this iPad", not "this iPhone" (#6901).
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
        XCTAssertTrue(vault.waitForExistence(timeout: 5))
        vault.tap()

        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let expected = isPad ? "Add this iPad to your Vault" : "Add this iPhone to your Vault"
        let other = isPad ? "Add this iPhone to your Vault" : "Add this iPad to your Vault"
        XCTAssertTrue(app.buttons[expected].waitForExistence(timeout: 10), "Expected “\(expected)”")
        XCTAssertFalse(app.buttons[other].exists)

        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = isPad ? "vault-ipad" : "vault-iphone"
        capture.lifetime = .keepAlways
        add(capture)
    }
}
