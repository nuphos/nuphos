import SwiftUI

/// The language the sign-in screens and the onboarding are shown in, picked before signing in.
/// Empty until someone picks one: the app then follows the system language.
enum OnboardingLanguage {
    static let preferenceKey = "onboarding.language"
    static let options = [
        ("en", "English"), ("zh-Hant", "繁體中文"), ("zh-Hans", "简体中文"),
        ("ja", "日本語"), ("ko", "한국어"), ("th", "ไทย"),
        ("id", "Bahasa Indonesia"), ("es", "Español"), ("fr", "Français"),
    ]

    static func effectiveCode(_ selection: String) -> String {
        if !selection.isEmpty { return selection }
        for preferred in Locale.preferredLanguages {
            if let match = options.first(where: { preferred == $0.0 || preferred.hasPrefix($0.0 + "-") }) {
                return match.0
            }
        }
        return "en"
    }

    static func locale(_ selection: String) -> Locale {
        Locale(identifier: effectiveCode(selection))
    }

    /// The picked language, or nil while nothing is picked, so the system language (which can be
    /// one this menu does not list) stays in charge.
    static func picked(_ selection: String) -> Locale? {
        selection.isEmpty ? nil : locale(selection)
    }
}

struct OnboardingLanguageMenu: View {
    @Binding var selection: String

    var body: some View {
        let effective = OnboardingLanguage.effectiveCode(selection)
        let label = OnboardingLanguage.options.first { $0.0 == effective }?.1 ?? "English"
        Menu {
            ForEach(OnboardingLanguage.options, id: \.0) { option in
                Button {
                    selection = option.0
                } label: {
                    if effective == option.0 {
                        Label(option.1, systemImage: "checkmark")
                    } else {
                        Text(verbatim: option.1)
                    }
                }
            }
        } label: {
            Label(label, systemImage: "globe")
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .frame(minHeight: 44)
        }
        .accessibilityIdentifier("onboarding.language")
    }
}
