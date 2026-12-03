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

    /// The notice is read in the person's language: every language the app ships, not only Chinese.
    func testTheNoticeIsTranslatedIntoEveryLanguage() {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/ai-consent-older-notice-responses.json")
        let headings = [
            ("ja", "ja_JP", "AI エージェントを使う前に"),
            ("ko", "ko_KR", "AI 에이전트를 사용하기 전에"),
            ("th", "th_TH", "ก่อนใช้งานเอเจนต์ AI"),
            ("id", "id_ID", "Sebelum Anda menggunakan agen AI"),
            ("es", "es_ES", "Antes de usar agentes de IA"),
        ]
        for (language, locale, heading) in headings {
            let app = XCUIApplication()
            app.launchArguments = ["-preview-login", "-preview-no-push",
                                   "-AppleLanguages", "(\(language))", "-AppleLocale", locale]
            app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
            app.launch()
            // A preview session can outlive a launch: sign in only when the form shows.
            let email = app.textFields["login.email"]
            let notice = app.staticTexts[heading]
            _ = email.waitForExistence(timeout: 20)
            if email.exists && !notice.exists {
                email.tap()
                email.typeText("alex@example.com")
                app.buttons["login.submit"].tap()
                let code = app.textFields["login.code"]
                XCTAssertTrue(code.waitForExistence(timeout: 10))
                code.tap()
                code.typeText("123456")
            }
            XCTAssertTrue(notice.waitForExistence(timeout: 20),
                          "The consent notice is not translated into \(language)")
            XCTAssertFalse(app.staticTexts["Who receives this data"].exists, "Part of the \(language) notice is in English")
            XCTAssertFalse(app.staticTexts["Your choice"].exists, "Part of the \(language) notice is in English")
            capture("Consent screen (\(language))")
            app.terminate()
        }
    }
}
