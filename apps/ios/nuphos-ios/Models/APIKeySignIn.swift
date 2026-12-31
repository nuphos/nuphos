import Foundation

/// The runtimes whose own CLI signs in with an API key, Desktop's `apiKeyProviders.ts`.
struct APIKeySignIn: Equatable {
    let vendor: String
    /// The account a key stands in for.
    let account: String
    /// A hint, not a gate: the vendor decides what it accepts.
    let prefix: String
    let keysPlace: String
    let keysURL: URL

    static func of(_ provider: RuntimeInstance.Provider) -> Self? {
        switch provider {
        case .claudeCode:
            .init(vendor: "Anthropic", account: "Claude", prefix: "sk-ant-", keysPlace: "Anthropic Console",
                  keysURL: URL(string: "https://console.anthropic.com/settings/keys")!)
        case .codex:
            .init(vendor: "OpenAI", account: "ChatGPT", prefix: "sk-", keysPlace: "OpenAI Platform",
                  keysURL: URL(string: "https://platform.openai.com/api-keys")!)
        default: nil
        }
    }

    /// Whether this was typed or pasted as a key, wherever it landed. No sign-in code starts this way.
    static func looksLikeKey(_ text: String) -> Bool { text.hasPrefix("sk-") }
}
