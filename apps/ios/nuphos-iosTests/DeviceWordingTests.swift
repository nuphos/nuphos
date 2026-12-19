#if os(iOS)
import Foundation
import Testing
import UIKit

/// Vault, the in-app browser and the dock name the device in hand: an iPad must not read "iPhone" (#6901).
enum DeviceWordingTests {
    static let keys = [
        "Add this iPhone to your Vault",
        "Set a passcode on this iPhone to keep Vault keys on it.",
        "Copied values are removed from the clipboard after a minute and never leave this iPhone.",
        "Uses this iPhone's sign-ins, not your Mac's.",
        "This Nuphos server is too old to share new Vault items from iPhone. Try again after it updates.",
        "%@ isn't on iPhone yet. It's open on your Mac.",
    ]
    /// These say "phone", not "iPhone", on an iPhone.
    static let phoneKeys = [
        "A free computer from us, or your own Mac or PC. Either way they keep working when your phone is locked, and you can open the Dock anytime to see what they’re doing.",
        "InstaBox runs computers. Your Nuphos computer is one of them, so your Bots keep their files and tools in one place and keep working when your phone is locked.",
        "Paste from phone",
        "Copy to phone",
    ]
    static let languages = ["en", "es", "fr", "id", "ja", "ko", "th", "zh-Hans", "zh-Hant"]

    static var expected: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }
    static var unexpected: String { expected == "iPad" ? "iPhone" : "iPad" }

    /// The running device picks its own wording through the same lookups the app uses.
    @Test static func theCurrentDeviceReadsItsOwnName() {
        let resolved = [
            String(localized: "Add this iPhone to your Vault"),
            String(localized: "Set a passcode on this iPhone to keep Vault keys on it."),
            String(localized: "Copied values are removed from the clipboard after a minute and never leave this iPhone."),
            String(localized: "Uses this iPhone's sign-ins, not your Mac's."),
            String(localized: "This Nuphos server is too old to share new Vault items from iPhone. Try again after it updates."),
            String(localized: "\("Browser") isn't on iPhone yet. It's open on your Mac."),
        ]
        for text in resolved {
            #expect(text.contains(expected) && !text.contains(unexpected), "\(text)")
        }
    }

    /// Every shipped language names the running device, not the other one.
    @Test(arguments: languages) static func everyLanguageNamesTheCurrentDevice(_ language: String) throws {
        let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj"), "No \(language).lproj")
        let bundle = try #require(Bundle(path: path))
        for key in keys {
            let text = bundle.localizedString(forKey: key, value: nil, table: "Localizable")
            #expect(text != key || language == "en", "\(language): \(key) is untranslated")
            #expect(text.contains(expected) && !text.contains(unexpected), "\(language): \(text)")
        }
        for key in phoneKeys {
            let text = bundle.localizedString(forKey: key, value: nil, table: "Localizable")
            #expect((text == key) == (language == "en" && expected == "iPhone"), "\(language): \(text)")
            #expect(text.contains("iPad") == (expected == "iPad"), "\(language): \(text)")
        }
    }
}
#endif
