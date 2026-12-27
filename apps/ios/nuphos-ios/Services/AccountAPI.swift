import Foundation

/// Account operations deliberately do not use the agent transport.
enum AccountAPI {
    /// Bump together with the displayed notice and backend AI_CONSENT_VERSION.
    static let aiConsentVersion = "2026-11-23"
    struct Consent: Codable { let version: String; let accepted: Bool }
    struct SignIn: Decodable { let token: String; let user: NuphosUser }
    struct OK: Decodable { let ok: Bool }
    /// For a 204 reply.
    struct Empty: Decodable {}

    /// `body` is sent as JSON; `upload` as raw bytes, such as an avatar image.
    static func request<T: Decodable>(_ path: String, method: String = "GET", token: String? = nil, body: [String: Any]? = nil, upload: Data? = nil) async throws -> T {
        try await StepUp.retrying(token: token) {
            try await requestOnce(path, method: method, token: token, body: body, upload: upload)
        }
    }

    private static func requestOnce<T: Decodable>(_ path: String, method: String, token: String?, body: [String: Any]?, upload: Data?) async throws -> T {
        var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "auth/\(path)"))
        request.httpMethod = method
        request.timeoutInterval = 30
        request.setValue(upload == nil ? "application/json" : "application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue("nuphos-ios/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown")", forHTTPHeaderField: "x-atlas-client")
        // GET ai-consent answers for the notice this build shows.
        request.setValue(aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body) }
        request.httpBody = upload ?? request.httpBody
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw NuphosAPI.Failure.invalidResponse }
        guard (200..<300).contains(response.statusCode) else {
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            let error = json?["error"] as? [String: Any]
            switch error?["code"] as? String {
            // A sign-in from before sessions. Unlike `unauthorized`, it never signs out.
            case "session_required": throw NuphosAPI.Failure.sessionRequired
            case "reauth_required":
                let method = (error?["details"] as? [String: Any])?["method"] as? String
                throw method == "mfa" ? NuphosAPI.Failure.reauthRequired : NuphosAPI.Failure.signInRequired
            case "mfa_required":
                if let token = (error?["details"] as? [String: Any])?["mfaToken"] as? String {
                    throw NuphosAPI.Failure.mfaRequired(token: token)
                }
            default: break
            }
            let message = error?["message"] as? String
            throw NuphosAPI.Failure.http(response.statusCode, message: signInErrorText(code: error?["code"] as? String) ?? message)
        }
        return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
    }

    /// Sign-in refusals the app words itself, by the backend's code; any other
    /// error shows the backend's own (English) message.
    static func signInErrorText(code: String?) -> String? {
        switch code {
        case "invalid_mfa_code": String(localized: "That code is not valid. Check it and try again.")
        case "mfa_too_many_attempts": String(localized: "Too many wrong codes. Wait a while, then try again.")
        case "mfa_challenge_expired": String(localized: "This sign-in has expired. Sign in again.")
        default: nil
        }
    }

    /// `GET /auth/sessions`: the account's sign-ins.
    static func signInSessions(token: String) async throws -> [SignInSession] {
        struct Envelope: Decodable { let sessions: [SignInSession] }
        let envelope: Envelope = try await request("sessions", token: token)
        return envelope.sessions
    }

    static func signOutSession(id: String, token: String) async throws {
        let _: Empty = try await request("sessions/\(id)", method: "DELETE", token: token)
    }

    /// Signs out every device but this one; returns how many.
    static func signOutOtherSessions(token: String) async throws -> Int {
        struct Revoked: Decodable { let revoked: Int }
        let result: Revoked = try await request("sessions", method: "DELETE", token: token)
        return result.revoked
    }

    /// `GET /auth/mcp-connections`: the AI tools connected over MCP. Nil from a
    /// backend without the list.
    static func connectedTools(token: String) async throws -> [ConnectedTool]? {
        struct Envelope: Decodable { let connections: [ConnectedTool] }
        do {
            let envelope: Envelope = try await request("mcp-connections", token: token)
            return envelope.connections
        } catch NuphosAPI.Failure.http(404, _) {
            return nil
        }
    }

    /// A connection that already ended counts as disconnected.
    static func disconnectTool(id: String, token: String) async throws {
        do {
            let _: Empty = try await request("mcp-connections/\(id)", method: "DELETE", token: token)
        } catch NuphosAPI.Failure.http(404, _) {}
    }

    // MARK: Two-factor authentication (Settings → Two-factor authentication)

    struct Passkey: Decodable, Equatable, Identifiable { let id: String; let name: String; let createdAt: String }
    struct MfaStatus: Decodable, Equatable {
        let enabled: Bool; let enabledAt: String?; let recoveryCodesRemaining: Int
        /// Absent from a backend without passkeys.
        var passkeys: [Passkey]? = nil
    }
    struct MfaSetup: Decodable, Equatable { let secret: String; let otpauthUrl: String }
    struct RecoveryCodes: Decodable { let recoveryCodes: [String] }

    static func mfaStatus(token: String) async throws -> MfaStatus { try await request("mfa", token: token) }

    static func startMfaSetup(token: String) async throws -> MfaSetup {
        try await request("mfa/totp/setup", method: "POST", token: token)
    }

    /// Turns it on; the recovery codes are shown only this once.
    static func confirmMfaSetup(code: String, token: String) async throws -> [String] {
        let result: RecoveryCodes = try await request("mfa/totp/confirm", method: "POST", token: token, body: ["code": code])
        return result.recoveryCodes
    }

    static func newRecoveryCodes(code: String, token: String) async throws -> [String] {
        let result: RecoveryCodes = try await request("mfa/recovery-codes", method: "POST", token: token, body: ["code": code])
        return result.recoveryCodes
    }

    // Passkeys: added once it is on, then usable wherever a code is.

    /// To finish a sign-in with a passkey.
    static func signInPasskeyOptions(mfaToken: String) async throws -> Passkeys.AssertionOptions {
        try await request("mfa/verify/options", method: "POST", body: ["mfaToken": mfaToken])
    }

    /// For this session: step-up, turning it off, removing a passkey.
    static func sessionPasskeyOptions(token: String) async throws -> Passkeys.AssertionOptions {
        try await request("mfa/passkey-options", method: "POST", token: token)
    }

    static func addPasskey(name: String, token: String) async throws {
        let options: Passkeys.RegistrationOptions = try await request("mfa/passkeys/options", method: "POST", token: token)
        let response = try await Passkeys.create(options)
        let _: Empty = try await request("mfa/passkeys", method: "POST", token: token, body: ["response": response, "name": name])
    }

    /// `answer` is a code, or a passkey's answer from `Passkeys.answer`.
    static func removePasskey(id: String, answer: Any, token: String) async throws {
        let key = answer is String ? "code" : "passkey"
        let _: Empty = try await request("mfa/passkeys/\(id)", method: "DELETE", token: token, body: [key: answer])
    }

    static func disableMfa(code: String, token: String) async throws {
        let _: Empty = try await request("mfa/disable", method: "POST", token: token, body: ["code": code])
    }

    /// Ends this device's session on the server. Best effort: sign-out never waits on it.
    static func endSession(token: String) async {
        var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "auth/sessions/current"))
        request.httpMethod = "DELETE"
        request.timeoutInterval = 10
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        _ = try? await URLSession.shared.data(for: request)
    }
}
