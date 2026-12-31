import Foundation
import Observation

/// Step-up re-authentication. With two-factor authentication on, some actions
/// answer `403 reauth_required` unless a code was entered in the last few
/// minutes. Every request helper runs through `retrying`: such a failure asks
/// for a code (the sheet `RootView` shows for `StepUpPrompt`), confirms it with
/// `POST /auth/mfa/reauth`, and sends the request once more.
///
/// Without two-factor authentication a few actions ask for a recent sign-in instead.
/// `signingInAgain` asks for a code sent by email, and sends the request once more in the new
/// session, so the app and what is being filled in stay as they are.
enum StepUp {
    nonisolated(nonsending) static func retrying<T>(token: String?, _ send: () async throws -> T) async throws -> T {
        do {
            return try await send()
        } catch NuphosAPI.Failure.reauthRequired {
            guard let token, await StepUpPrompt.shared.confirm(token: token, signIn: false) != nil else {
                throw NuphosAPI.Failure.reauthRequired
            }
            return try await send()
        }
    }

    nonisolated(nonsending) static func signingInAgain<T>(token: String, _ send: (String) async throws -> T) async throws -> T {
        do {
            return try await send(token)
        } catch NuphosAPI.Failure.signInRequired {
            guard let fresh = await StepUpPrompt.shared.confirm(token: token, signIn: true) else {
                throw NuphosAPI.Failure.signInRequired
            }
            // Only this request uses the new session.
            defer { Task { await AccountAPI.endSession(token: fresh) } }
            return try await send(fresh)
        }
    }
}

/// The one code prompt for every request that needs it; requests that need it
/// together wait on the same answer.
@MainActor @Observable
final class StepUpPrompt {
    static let shared = StepUpPrompt()

    /// The account asking; set while the sheet is up.
    private(set) var token: String?
    /// Whether it asks for a new sign-in instead of a two-factor code.
    private(set) var signIn = false
    /// Shows the sheet over whatever is on screen; set by `RootView`. Without
    /// it (the share extension) nothing asks.
    var present: (@MainActor (StepUpPrompt) -> Void)?
    private var waiting: [CheckedContinuation<String?, Never>] = []

    /// The session to repeat the request in; nil when the person cancelled.
    func confirm(token: String, signIn: Bool) async -> String? {
        guard let present else { return nil }
        return await withCheckedContinuation { continuation in
            waiting.append(continuation)
            if self.token == nil {
                self.token = token
                self.signIn = signIn
                present(self)
            }
        }
    }

    /// Sends the code; throws when it is refused, which keeps the sheet up.
    func submit(code: String) async throws {
        guard let token else { return }
        struct Empty: Decodable {}
        let _: Empty = try await AccountAPI.request("mfa/reauth", method: "POST", token: token, body: ["code": code])
        finish(token)
    }

    /// Signs in again with the code sent to `email`; throws when it is refused, which keeps the sheet up.
    func submitSignIn(email: String, code: String) async throws {
        guard let token else { return }
        let fresh: AccountAPI.SignIn = try await AccountAPI.request("email/verify-code", method: "POST", body: ["email": email, "code": code])
        _ = NuphosAPI.rememberOrigin(NuphosAPI.baseURL(for: token).absoluteString, token: fresh.token)
        // Cancelled while the code was checked: nothing uses the new session.
        guard self.token == token else { return await AccountAPI.endSession(token: fresh.token) }
        finish(fresh.token)
    }

    /// Answers with a passkey instead of a code.
    func submitPasskey() async throws {
        guard let token else { return }
        let answer = try await Passkeys.answer(try await AccountAPI.sessionPasskeyOptions(token: token))
        struct Empty: Decodable {}
        let _: Empty = try await AccountAPI.request("mfa/reauth", method: "POST", token: token, body: ["passkey": answer])
        finish(token)
    }

    func cancel() { finish(nil) }

    private func finish(_ session: String?) {
        token = nil
        let continuations = waiting
        waiting = []
        continuations.forEach { $0.resume(returning: session) }
    }
}
