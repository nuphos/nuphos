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

    /// Types once the field has the keyboard: a tap right after launch does not always give it (#6561).
    private func type(_ text: String, into field: XCUIElement) {
        let focused = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: field)
        field.tap()
        if XCTWaiter.wait(for: [focused], timeout: 5) != .completed { field.tap() }
        field.typeText(text)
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
        type("alex@example.com", into: email)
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

    /// The notice is read in the person's language: every language the app ships, not only Chinese.
    /// The notice's legal text ships in English until a native speaker reviews each translation
    /// (#3031), while the screen's buttons follow the app's language.
    func testTheNoticeStaysInEnglishWhileItsButtonsAreTranslated() {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/ai-consent-older-notice-responses.json")
        let buttons = [
            ("ja", "ja_JP", "同意して続行"),
            ("ko", "ko_KR", "동의하고 계속"),
            ("th", "th_TH", "ยอมรับและดำเนินการต่อ"),
            ("id", "id_ID", "Setuju dan lanjutkan"),
            ("es", "es_ES", "Aceptar y continuar"),
            ("fr", "fr_FR", "Accepter et continuer"),
        ]
        for (language, locale, agree) in buttons {
            let app = XCUIApplication()
            app.launchArguments = ["-preview-login", "-preview-no-push",
                                   "-AppleLanguages", "(\(language))", "-AppleLocale", locale]
            app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
            app.launch()
            // A preview session can outlive a launch: sign in only when the form shows.
            let email = app.textFields["login.email"]
            let notice = app.staticTexts["Before you use AI agents"]
            _ = email.waitForExistence(timeout: 20)
            if email.exists && !notice.exists {
                type("alex@example.com", into: email)
                app.buttons["login.submit"].tap()
                let code = app.textFields["login.code"]
                XCTAssertTrue(code.waitForExistence(timeout: 10))
                code.tap()
                code.typeText("123456")
            }
            XCTAssertTrue(notice.waitForExistence(timeout: 20), "The \(language) notice is not in English")
            XCTAssertTrue(app.staticTexts["Who receives this data"].exists, "Part of the \(language) notice is translated")
            XCTAssertTrue(app.staticTexts["Your choice"].exists, "Part of the \(language) notice is translated")
            XCTAssertTrue(app.buttons[agree].exists, "The \(language) button is not translated")
            capture("Consent screen (\(language))")
            app.terminate()
        }
    }
}
