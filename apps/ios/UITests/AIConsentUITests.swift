import XCTest

/// A backend that answers with the notice before this build's must not lock the
/// app out: the user reads the notice this build shows and agreeing goes through.
final class AIConsentUITests: XCTestCase {
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testAgreeingGoesThroughWhenTheBackendAnswersWithAnOlderNotice() {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/ai-consent-older-notice-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-login", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let email = app.textFields["login.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 20))
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["login.submit"].tap()
        let code = app.textFields["login.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        code.tap()
        code.typeText("123456")
        let agree = app.buttons["Agree and continue"]
        XCTAssertTrue(agree.waitForExistence(timeout: 20))
        capture("Consent screen")
        agree.tap()
        capture("After agreeing")
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 20), "agreeing left the user on the consent screen")
    }
}
