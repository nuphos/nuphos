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
    static let languages = ["en", "es", "fr", "id", "ja", "ko", "th", "zh-Hans", "zh-Hant"]

    /// Every language carries an iPad wording and keeps the iPhone one as the default.
    @Test static func everyLanguageHasAnIPadVariant() throws {
        for language in languages {
            let path = try #require(Bundle.main.path(forResource: "Localizable", ofType: "stringsdict", inDirectory: nil, forLocalization: language),
                                    "No compiled stringsdict for \(language)")
            let table = try #require(NSDictionary(contentsOfFile: path) as? [String: Any])
            // Xcode compiles the `other` wording into Localizable.strings and only the overrides here.
            let stringsPath = try #require(Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: language))
            let strings = try #require(NSDictionary(contentsOfFile: stringsPath) as? [String: String])
            for key in keys {
                let entry = try #require(table[key] as? [String: Any], "\(key) has no device variants in \(language)")
                let devices = try #require(entry["NSStringDeviceSpecificRuleType"] as? [String: String], "\(key) in \(language)")
                let iPad = try #require(devices["ipad"]), other = try #require(strings[key], "\(key) has no default wording in \(language)")
                #expect(iPad.contains("iPad") && !iPad.contains("iPhone"), "\(language): \(iPad)")
                #expect(other.contains("iPhone"), "\(language): \(other)")
            }
        }
    }

    /// The running device picks its own wording.
    @Test static func theCurrentDeviceReadsItsOwnName() {
        let expected = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        let unexpected = expected == "iPad" ? "iPhone" : "iPad"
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
}
#endif
