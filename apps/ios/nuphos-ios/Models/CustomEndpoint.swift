import Foundation

/// A runtime's own gateway or compatible API in place of an account sign-in, as its computer
/// keeps it: Desktop's `CustomProviderInput`, `CustomProviderSaved` and `CustomProviderCheck`.
enum CustomEndpoint {
    /// What the computer has saved. The key itself is never returned.
    struct Saved: Decodable, Equatable {
        var type: String? = nil
        let baseUrl: String
        let models: [String]
        var hasKey: Bool? = nil
    }

    struct SavedEnvelope: Decodable { let provider: Saved? }

    /// What the one test request found.
    struct Check: Decodable, Equatable {
        struct Failure: Decodable, Equatable {
            /// `key`, `api` or `redirect`.
            let reason: String
            let request: String
        }
        struct Models: Decodable, Equatable {
            let answered: Int
            let total: Int
        }

        let host: String
        let reached: Bool
        var ms: Int? = nil
        var failure: Failure? = nil
        var models: Models? = nil
    }

    static let azureProviders: Set<RuntimeInstance.Provider> = [.codex, .opencode]

    /// The form as typed, checked by the computer's own rules.
    struct Draft: Equatable {
        let provider: RuntimeInstance.Provider
        var saved: Saved?
        var azure = false
        var baseURL = ""
        var resource = ""
        var apiKey = ""
        /// Replace was tapped, so the saved key is no longer used.
        var replacingKey = false
        var models = ""

        init(provider: RuntimeInstance.Provider, saved: Saved? = nil) {
            self.provider = provider
            self.saved = saved
            guard let saved else { return }
            azure = saved.type == "azure"
            if azure {
                resource = URLComponents(string: saved.baseUrl)?.host?.split(separator: ".").first.map(String.init) ?? ""
            } else {
                baseURL = saved.baseUrl
            }
            models = saved.models.joined(separator: "\n")
        }

        var address: String {
            azure ? "https://\(Self.trim(resource)).openai.azure.com" : Self.trim(baseURL)
        }
        var modelIds: [String] { models.split(whereSeparator: \.isNewline).map { Self.trim(String($0)) }.filter { !$0.isEmpty } }
        var needsModels: Bool { azure || provider == .opencode }
        /// OpenCode also takes a gateway on that computer that asks for no key.
        var keyOptional: Bool {
            provider == .opencode && !azure && Self.loopback.contains(URLComponents(string: address)?.host?.lowercased() ?? "")
        }
        /// The saved key is only ever used at the address it was saved for.
        var keepsKey: Bool {
            guard !replacingKey, let saved, saved.hasKey == true else { return false }
            return Self.origin(saved.baseUrl) != nil && Self.origin(saved.baseUrl) == Self.origin(address)
        }

        /// Whether the address breaks its rule. Nothing is said while the scheme is still being typed.
        var addressProblem: Bool {
            if azure {
                let typed = Self.trim(resource)
                return !typed.isEmpty && typed.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9-]{1,62}/) == nil
            }
            let typed = Self.trim(baseURL)
            if "https://".hasPrefix(typed) || "http://".hasPrefix(typed) { return false }
            return Self.origin(typed) == nil
        }

        var complete: Bool {
            let typed = Self.trim(azure ? resource : baseURL)
            return !typed.isEmpty && !addressProblem && Self.origin(address) != nil
                && (!needsModels || !modelIds.isEmpty)
                && (keyOptional || keepsKey || !Self.trim(apiKey).isEmpty)
        }

        /// What Save and Test Connection send. Without a key the computer uses the one it keeps.
        func body(teamId: String) -> JSONValue {
            var body: [String: JSONValue] = [
                "teamId": .string(teamId), "baseUrl": .string(address), "models": .array(modelIds.map(JSONValue.string)),
            ]
            if azure { body["type"] = .string("azure") }
            let key = Self.trim(apiKey)
            if !keepsKey, !key.isEmpty { body["apiKey"] = .string(key) }
            return .object(body)
        }

        private static func trim(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

        private static let loopback: Set = ["localhost", "127.0.0.1", "[::1]", "::1"]

        /// Scheme, host and port of an address the computer accepts: https, or http to itself, with no sign-in in it.
        private static func origin(_ address: String) -> String? {
            guard let url = URLComponents(string: address), let host = url.host?.lowercased(), !host.isEmpty,
                  url.user == nil, url.password == nil else { return nil }
            let scheme = url.scheme?.lowercased()
            guard scheme == "https" || (scheme == "http" && loopback.contains(host)) else { return nil }
            return "\(scheme!)://\(host):\(url.port ?? (scheme == "https" ? 443 : 80))"
        }
    }
}
