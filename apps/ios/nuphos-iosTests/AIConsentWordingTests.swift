import Foundation
import Testing

/// The AI consent notice's legal text ships in English until a native speaker reviews each
/// translation (#3031), while the screen's button follows the app's language.
enum AIConsentWordingTests {
    static let notice = ["Before you use AI agents", "Who receives this data", "Your choice"]
    static let buttons = [
        ("ja", "同意して続行"),
        ("ko", "동의하고 계속"),
        ("th", "ยอมรับและดำเนินการต่อ"),
        ("id", "Setuju dan lanjutkan"),
        ("es", "Aceptar y continuar"),
        ("fr", "Accepter et continuer"),
    ]

    /// Every shipped language but Chinese reads the notice in English and its own button,
    /// through the same lookups `AIConsentView` makes.
    @Test(arguments: buttons) static func theNoticeStaysInEnglishWhileItsButtonIsTranslated(_ language: String, _ agree: String) throws {
        let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj"), "No \(language).lproj")
        let bundle = try #require(Bundle(path: path))
        for key in notice {
            #expect(bundle.localizedString(forKey: key, value: nil, table: "Localizable") == key, "\(language): \(key) is translated")
        }
        #expect(bundle.localizedString(forKey: "Agree and continue", value: nil, table: "Localizable") == agree,
                "The \(language) button is not translated")
    }
}
