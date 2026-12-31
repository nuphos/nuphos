import AuthenticationServices
import Foundation
import Observation
import SwiftUI

/// Source of truth for "who is signed in". One instance lives for the app's
/// lifetime and every screen reads `state` from it.
@Observable
final class AuthSession {
    enum State: Equatable {
        /// Launch: checking the Keychain for a token and validating it.
        case restoring
        /// No usable session. `error` is copy for the login screen.
        case signedOut(error: String?)
        /// The browser is up, or we are exchanging the callback for a user.
        case signingIn
        case signedIn(NuphosUser)
    }

    private(set) var state: State = .restoring {
        didSet {
            switch state {
            case .signedIn(let user):
                Analytics.shared.identify(user)
                reportUsageData()
                if aiConsentAccepted, let version = aiConsentVersion {
                    LaunchCache.write(LaunchCache.User(user: user, aiConsentVersion: version))
                }
            case .signedOut: Analytics.shared.reset()
            case .restoring, .signingIn: break
            }
        }
    }
    /// Sent on every sign-in and launch too, so a choice made earlier or offline arrives.
    /// Reports go one at a time, each reading the choice as it is sent, so the newest one lands last.
    func reportUsageData() {
        usageReport = Task { [previous = usageReport] in
            await previous?.value
            guard let token, let choice = Analytics.shared.usageDataChoice else { return }
            await AccountAPI.setUsageData(choice.send, deviceID: choice.deviceID, token: token)
        }
    }
    private var usageReport: Task<Void, Never>?

    private(set) var sharingLoginID: UUID?
    private(set) var token: String?
    private(set) var aiConsentAccepted = false {
        // Without a sign-in that shares data, nothing stays behind for the widget.
        didSet { if !aiConsentAccepted { BotWidgetSnapshot.clear() } }
    }
    private(set) var aiConsentVersion: String?
    private(set) var aiConsentError: String?
    /// A sign-in that needs the account's second factor: its challenge, and the
    /// backend it came from. The sign-in screen asks for the code.
    private(set) var mfaChallenge: (token: String, origin: String)?

    let savedAccounts: SavedAccounts = {
        #if DEBUG
        // Fixture logins and restored previews must never read or overwrite real accounts.
        // The same check `PreviewIsolation.installIfPreview` makes, which runs after this.
        if PreviewIsolation.isPreview(arguments: CommandLine.arguments, fixture: PreviewIsolation.launchFixture()) {
            return SavedAccounts(read: { nil }, write: { _ in })
        }
        #endif
        return SavedAccounts()
    }()
    private(set) var generation = 0
    /// Home was painted from the cache but the launch check could not reach
    /// Nuphos, so the token is still unchecked. RootView checks again on return.
    private(set) var unverified = false
    private(set) var accountError: String?
    private(set) var addingAccount = false
    private var returnAccountID: String?
    private var identityOrigin = NuphosAPI.baseURL.absoluteString
    private var pushActivation: Task<Void, Never>?
    private var pushCleanup: Task<Void, Never>?

    static let tokenKey = "session-token"
    private let presentationContext = WebAuthPresentationContext()
    private var webSession: ASWebAuthenticationSession?

    var user: NuphosUser? {
        if case .signedIn(let user) = state { return user }
        return nil
    }

    func restoreForSharing(_ lease: SharedShareSession.Record) async throws {
        try SharedShareSession.validate(lease)
        guard ["https", "http"].contains(lease.backend.scheme?.lowercased() ?? ""),
              lease.backend.host != nil, lease.backend.user == nil, lease.backend.password == nil else { throw SharedShareSession.Failure.identity }
        guard NuphosAPI.rememberOrigin(lease.backend.absoluteString, token: lease.token) else { throw SharedShareSession.Failure.identity }
        NuphosAPI.sharedSessionBaseURL = lease.backend
        let user = try await NuphosAPI.currentUser(token: lease.token)
        try SharedShareSession.validate(lease)
        guard user.id == lease.accountID else { throw SharedShareSession.Failure.identity }
        token = lease.token
        await loadAIConsent()
        guard aiConsentAccepted else { throw SharedShareSession.Failure.unavailable }
        state = .signedIn(user)
    }

    // MARK: - Launch

    /// Restores a saved session. The user the last launch showed opens Home
    /// at once while the token is checked behind it. A token the backend no
    /// longer honours is discarded; a network failure keeps it, and without
    /// a cached user asks the user to retry.
    func restore() async {
        #if DEBUG
        // `-preview-home` launch argument: render the home screen with a
        // sample user, for UI work without a real sign-in.
        #if targetEnvironment(simulator)
        if CommandLine.arguments.contains("-clear-preview") {
            UserDefaults.standard.removeObject(forKey: "previewResponses")
        } else if let fixture = ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_RESPONSES"] {
            UserDefaults.standard.set(fixture, forKey: "previewResponses")
        }
        let previewFixture = UserDefaults.standard.string(forKey: "previewResponses")
        #else
        let previewFixture: String? = nil
        #endif
        // Login fixtures exercise the real form without creating a real account.
        if CommandLine.arguments.contains("-preview-login") {
            if previewFixture != nil { URLProtocol.registerClass(PreviewTransport.self) }
            state = .signedOut(error: nil)
            return
        }
        if !CommandLine.arguments.contains("-share-verification") && (CommandLine.arguments.contains("-preview-home") || previewFixture != nil) {
            if previewFixture != nil {
                URLProtocol.registerClass(PreviewTransport.self)
                token = "preview-only"
                Task { await PushNotifications.shared.activate(authToken: "preview-only") }
            }
            aiConsentAccepted = !CommandLine.arguments.contains("-preview-consent")
            aiConsentVersion = AccountAPI.aiConsentVersion
            state = .signedIn(.preview)
            if CommandLine.arguments.contains("-preview-saved-account") {
                try? savedAccounts.save(user: .preview, token: "preview-only", origin: NuphosAPI.baseURL.absoluteString)
            }
            return
        }
        #endif

        // The active account, or a token from before saved accounts. Both open
        // the same way, with no reset first: nothing is open to reset, and a
        // reset would drop the cache this launch paints from.
        try? savedAccounts.reload()
        let account = savedAccounts.active
        let saved: String
        if let account, let accountToken = account.token {
            saved = accountToken
            UserDefaults.standard.set(account.origin, forKey: NuphosAPI.baseURLKey)
            identityOrigin = account.origin
        } else if !savedAccounts.hasRegistry, savedAccounts.error == nil, let legacy = Keychain.read(Self.tokenKey) {
            saved = legacy
        } else {
            state = .signedOut(error: nil)
            return
        }

        let expected = generation
        token = saved
        unverified = false
        if let cached = LaunchCache.read(LaunchCache.User.self), cached.aiConsentVersion == AccountAPI.aiConsentVersion,
           account == nil || cached.user.id == account?.user.id {
            aiConsentAccepted = true
            aiConsentVersion = cached.aiConsentVersion
            state = .signedIn(cached.user)
        }
        do {
            let user = try await NuphosAPI.currentUser(token: saved)
            guard generation == expected, token == saved else { return }
            if let account, user.id != account.user.id { throw NuphosAPI.Failure.unauthorized }
            try savedAccounts.save(user: user, token: saved, origin: identityOrigin)
            clearLegacyToken()
            await loadAIConsent()
            // Home may already be open from the cache, so the user can sign
            // out, or in again, before this answers. That session wins.
            guard generation == expected, token == saved else { return }
            sharingLoginID = try? SharedShareSession.publishLogin(token: saved, accountID: user.id, backend: NuphosAPI.baseURL(for: saved))
            state = .signedIn(user)
        } catch NuphosAPI.Failure.unauthorized {
            guard generation == expected, token == saved else { return }
            clearToken()
            guard let account else { state = .signedOut(error: nil); return }
            do { try savedAccounts.invalidate(account.id) }
            catch { state = .signedOut(error: String(localized: "We could not remove the expired session. Try again.")); return }
            state = .signedOut(error: String(localized: "This account's session expired. Sign in again."))
        } catch {
            // Offline: a Home painted from the cache stays, as a chat app's does.
            guard generation == expected, token == saved else { return }
            if self.user != nil { unverified = true; return }
            token = nil
            state = .signedOut(error: String(localized: "We could not reach Nuphos. Check your connection and try again."))
        }
    }

    // MARK: - Sign in

    func dismissSignInError() {
        if case .signedOut(let error) = state, error != nil { state = .signedOut(error: nil) }
    }

    func signIn(provider: NuphosWeb.Provider) async {
        guard state != .signingIn else { return }
        let expected = generation
        let origin = NuphosAPI.baseURL.absoluteString
        state = .signingIn

        do {
            let verifier = try NuphosWeb.randomSecret()
            let clientState = try NuphosWeb.randomSecret()
            struct Registration: Decodable { let handle: String }
            let registration: Registration = try await AccountAPI.request("native/session", method: "POST", body: [
                "redirectUri": "nuphos://google-callback", "codeChallenge": NuphosWeb.challenge(verifier),
                "codeChallengeMethod": "S256", "clientState": clientState
            ])
            guard generation == expected, NuphosAPI.baseURL.absoluteString == origin else { return }
            let callback = try await authenticate(url: NuphosWeb.loginURL(baseURL: NuphosAPI.baseURL, handle: registration.handle, provider: provider))
            guard generation == expected, NuphosAPI.baseURL.absoluteString == origin else { return }
            switch NuphosWeb.parseCallback(callback, expectedState: clientState) {
            case .code(let code):
                let result: AccountAPI.SignIn = try await AccountAPI.request("native/session/redeem", method: "POST", body: [
                    "handle": registration.handle, "codeVerifier": verifier, "code": code
                ])
                try await complete(token: result.token, expected: expected, origin: origin)
            case .failure(let message): state = .signedOut(error: message)
            case nil: state = .signedOut(error: String(localized: "Unexpected sign-in response. Please try again."))
            }
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            if generation == expected { state = .signedOut(error: nil) }
        } catch NuphosAPI.Failure.mfaRequired(let challenge) {
            if generation == expected { askForMfa(challenge, origin: origin) }
        } catch {
            if generation == expected { state = .signedOut(error: error.localizedDescription) }
        }
    }

    /// Exchanges a fresh token for the user, and only then persists it: a
    /// token that cannot fetch its own user is not a session worth keeping.
    /// Throws, so the sign-in screen can say why rather than offer a spent code again.
    private func complete(token: String, expected: Int, origin: String) async throws {
        guard generation == expected, NuphosAPI.baseURL.absoluteString == origin else { return }
        guard NuphosAPI.rememberOrigin(origin, token: token) else { throw NuphosAPI.Failure.unauthorized }
        let user = try await NuphosAPI.currentUser(token: token)
        guard generation == expected, NuphosAPI.baseURL.absoluteString == origin else { return }
        await pushCleanup?.value
        guard generation == expected, NuphosAPI.baseURL.absoluteString == origin else { return }
        try savedAccounts.save(user: user, token: token, origin: origin)
        clearLegacyToken()
        self.token = token
        identityOrigin = origin
        addingAccount = false
        returnAccountID = nil
        await loadAIConsent()
        guard generation == expected, self.token == token else { return }
        sharingLoginID = try? SharedShareSession.publishLogin(token: token, accountID: user.id, backend: NuphosAPI.baseURL(for: token))
        state = .signedIn(user)
        Analytics.shared.track("login")
    }

    func addAccount() {
        returnAccountID = savedAccounts.active?.id
        addingAccount = true
        resetIdentity()
        state = .signedOut(error: nil)
    }

    func cancelAddAccount() async {
        let previous = returnAccountID
        addingAccount = false
        returnAccountID = nil
        if let previous { await selectAccount(previous) }
        else { resetIdentity(); state = .signedOut(error: nil) }
    }

    func selectAccount(_ id: String) async {
        guard let account = savedAccounts.accounts.first(where: { $0.id == id }) else { return }
        if account.token == nil {
            addAccount()
            UserDefaults.standard.set(account.origin, forKey: NuphosAPI.baseURLKey)
            return
        }
        guard let saved = account.token else { return }
        if savedAccounts.active?.id == id, token == saved, user?.id == account.user.id { return }
        do { try savedAccounts.select(id) }
        catch { accountError = String(localized: "We could not save the account selection. Try again."); return }
        resetIdentity()
        addingAccount = false
        returnAccountID = nil
        let expected = generation
        state = .restoring
        await pushCleanup?.value
        guard generation == expected else { return }
        UserDefaults.standard.set(account.origin, forKey: NuphosAPI.baseURLKey)
        identityOrigin = account.origin
        token = saved
        do {
            let user = try await NuphosAPI.currentUser(token: saved)
            guard generation == expected else { return }
            guard user.id == account.user.id else { throw NuphosAPI.Failure.unauthorized }
            try savedAccounts.save(user: user, token: saved, origin: account.origin)
            await loadAIConsent()
            guard generation == expected else { return }
            sharingLoginID = try? SharedShareSession.publishLogin(token: saved, accountID: user.id, backend: NuphosAPI.baseURL(for: saved))
            state = .signedIn(user)
        } catch NuphosAPI.Failure.unauthorized {
            guard generation == expected else { return }
            do { try savedAccounts.invalidate(id) }
            catch { state = .signedOut(error: String(localized: "We could not remove the expired session. Try again.")); return }
            token = nil
            state = .signedOut(error: String(localized: "This account's session expired. Sign in again."))
        } catch {
            guard generation == expected else { return }
            token = nil
            state = .signedOut(error: String(localized: "We could not open this account. Check your connection and try again."))
        }
    }

    func removeAccount(_ id: String) {
        guard let account = savedAccounts.accounts.first(where: { $0.id == id }) else { return }
        if savedAccounts.active?.id == id, token != nil { signOut(); return }
        do { try savedAccounts.remove(id) }
        catch { accountError = String(localized: "We could not remove this saved account. Try again."); return }
        let cleanup = pushCleanup
        if let token = account.token { Task { await cleanup?.value; await AccountAPI.endSession(token: token) } }
    }

    private func resetIdentity() {
        accountError = nil
        sharingLoginID = nil
        SharedShareSession.revoke()
        PushNotifications.shared.invalidateRouting()
        generation += 1
        unverified = false
        webSession?.cancel()
        webSession = nil
        let previous = pushCleanup
        let activation = pushActivation
        pushCleanup = Task { await previous?.value; await activation?.value; await PushNotifications.shared.deactivate() }
        token = nil
        aiConsentAccepted = false
        aiConsentVersion = nil
        aiConsentError = nil
        clearLocalData()
    }

    /// What this device keeps for the account beside the widget's Bots, which `aiConsentAccepted` clears.
    private func clearLocalData() {
        ComposerDrafts.clear()
        LaunchCache.clear()
        TransferFiles.clear()
        BotShareSuggestions.forgetAll()
        #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
        CarVoiceHistory.clear()
        #endif
    }

    func activatePush() async {
        let expected = generation
        await pushCleanup?.value
        guard expected == generation, let token, user != nil else { return }
        let task = Task {
            guard self.generation == expected, self.token == token else { return }
            await PushNotifications.shared.activate(authToken: token)
        }
        pushActivation = task
        await task.value
    }

    private func authenticate(url: URL) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(
                url: url,
                callback: .customScheme(NuphosWeb.callbackScheme)
            ) { callbackURL, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let callbackURL {
                    continuation.resume(returning: callbackURL)
                } else {
                    continuation.resume(throwing: Failure.noCallback)
                }
            }
            session.presentationContextProvider = presentationContext
            // Shared cookies: a Google account already signed in on this
            // device is one tap away instead of a full credential entry.
            session.prefersEphemeralWebBrowserSession = false
            webSession = session

            if !session.start() {
                continuation.resume(throwing: Failure.couldNotStart)
            }
        }
    }

    /// A failed lookup keeps what is known: nothing on a fresh sign-in, the
    /// cached answer on a launch that already opened Home.
    ///
    /// The backend names the notice it is asking about and whether this account
    /// has accepted it, so both are taken as given. A backend older than this
    /// build answers with the previous notice, and comparing that answer against
    /// the notice this build ships would leave the account with no way to agree.
    func loadAIConsent() async {
        aiConsentError = nil
        guard let token else { return }
        let expected = generation
        let before = aiConsentAccepted
        do {
            let result: AccountAPI.Consent = try await AccountAPI.request("ai-consent", token: token)
            // A choice made while this was loading is newer than its answer.
            guard generation == expected, self.token == token, aiConsentAccepted == before else { return }
            aiConsentVersion = result.version
            aiConsentAccepted = result.accepted
            // Turned off on another device. A notice not agreed to yet, as after an update, keeps the drafts.
            if !result.accepted, before || result.declined == true { clearLocalData() }
        } catch { if generation == expected, !Task.isCancelled { aiConsentError = error.localizedDescription } }
    }

    /// Answers for the notice the backend asked about, or, before it has
    /// answered at all, the one this build shows.
    func setAIConsent(accepted: Bool) async throws {
        guard let token else { throw NuphosAPI.Failure.unauthorized }
        let version = aiConsentVersion ?? AccountAPI.aiConsentVersion
        let expected = generation
        let result: AccountAPI.Consent = try await AccountAPI.request("ai-consent", method: "PUT", token: token, body: ["version": version, "accepted": accepted])
        guard generation == expected, self.token == token else { return }
        aiConsentAccepted = result.accepted
        if !accepted { clearLocalData() }
    }

    func emailSignIn(email: String, credential: String, password: Bool, newPassword: String? = nil) async throws {
        guard state != .signingIn else { return }
        let expected = generation
        let origin = NuphosAPI.baseURL.absoluteString
        state = .signingIn
        do {
            var body = ["email": email]
            body[password ? "password" : "code"] = credential
            if let newPassword { body["password"] = newPassword }
            let path = newPassword != nil ? "password/set" : password ? "password/sign-in" : "email/verify-code"
            let result: AccountAPI.SignIn = try await AccountAPI.request(path, method: "POST", body: body)
            try await complete(token: result.token, expected: expected, origin: origin)
        } catch NuphosAPI.Failure.mfaRequired(let challenge) {
            if generation == expected { askForMfa(challenge, origin: origin) }
        } catch {
            if generation == expected { state = .signedOut(error: error.localizedDescription) }
            throw error
        }
    }

    private func askForMfa(_ challenge: String, origin: String) {
        mfaChallenge = (challenge, origin)
        state = .signedOut(error: nil)
    }

    /// The second step of a sign-in that asked for it: an authenticator or
    /// recovery code. Throws when the code is refused, so the screen can say so.
    func verifyMfa(code: String) async throws { try await verifyMfa(["code": code]) }

    /// The same step answered with a passkey (`Passkeys.answer`).
    func verifyMfa(passkey: [String: Any]) async throws { try await verifyMfa(["passkey": passkey]) }

    private func verifyMfa(_ answer: [String: Any]) async throws {
        guard let challenge = mfaChallenge, state != .signingIn else { return }
        let expected = generation
        state = .signingIn
        do {
            let result: AccountAPI.SignIn = try await AccountAPI.request(
                "mfa/verify", method: "POST", body: answer.merging(["mfaToken": challenge.token]) { a, _ in a }
            )
            mfaChallenge = nil
            try await complete(token: result.token, expected: expected, origin: challenge.origin)
        } catch {
            if generation == expected { state = .signedOut(error: nil) }
            throw error
        }
    }

    func cancelMfa() { mfaChallenge = nil }

    // MARK: - Signed in

    /// Re-fetches the user, e.g. on pull-to-refresh. A 401 signs out.
    func updateProfile(name: String, username: String, avatarURL: String) async throws {
        guard let token else { throw NuphosAPI.Failure.unauthorized }
        let expected = generation
        let user: NuphosUser = try await AccountAPI.request("me", method: "PATCH", token: token, body: ["name": name, "username": username, "avatarURL": avatarURL])
        guard generation == expected, self.token == token else { return }
        try savedAccounts.save(user: user, token: token, origin: identityOrigin)
        state = .signedIn(user)
    }

    /// Uploads a profile photo, or removes it with `nil`.
    func setAvatar(_ image: Data?) async throws {
        guard let token else { throw NuphosAPI.Failure.unauthorized }
        let expected = generation
        let user: NuphosUser = try await AccountAPI.request("me/avatar", method: image == nil ? "DELETE" : "PUT", token: token, upload: image)
        guard generation == expected, self.token == token else { return }
        try savedAccounts.save(user: user, token: token, origin: identityOrigin)
        state = .signedIn(user)
    }

    func refreshUser() async {
        guard let token, case .signedIn = state else { return }
        let expected = generation
        do {
            let user = try await NuphosAPI.currentUser(token: token)
            guard generation == expected, self.token == token else { return }
            try savedAccounts.save(user: user, token: token, origin: identityOrigin)
            state = .signedIn(user)
        } catch NuphosAPI.Failure.unauthorized {
            guard generation == expected, self.token == token else { return }
            signOut(error: NuphosAPI.Failure.unauthorized.localizedDescription)
        } catch {
            // Keep showing what we have; transient failures are not a reason
            // to drop a session.
        }
    }

    func signOut(error: String? = nil) {
        let ended = token
        if let id = savedAccounts.active?.id {
            do { try savedAccounts.remove(id) }
            catch { accountError = String(localized: "We could not sign out. Try again."); return }
        }
        Analytics.shared.track("logout")
        resetIdentity()
        addingAccount = false
        returnAccountID = nil
        clearLegacyToken()
        #if DEBUG
        if !PreviewIsolation.isActive { Keychain.delete("openai-api-key") }
        #else
        Keychain.delete("openai-api-key")
        #endif
        let cleanup = pushCleanup
        Task {
            await cleanup?.value
            if let ended { await AccountAPI.endSession(token: ended) }
        }
        state = .signedOut(error: error)
    }

    private func clearLegacyToken() {
        #if DEBUG
        guard !PreviewIsolation.isActive else { return }
        #endif
        Keychain.delete(Self.tokenKey)
    }

    private func clearToken() {
        sharingLoginID = nil
        SharedShareSession.revoke()
        BotShareSuggestions.forgetAll()
        #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
        CarVoiceHistory.clear()
        #endif
        clearLegacyToken()
        LaunchCache.clear()
        TransferFiles.clear()
        token = nil
        aiConsentAccepted = false
        aiConsentVersion = nil
    }

    enum Failure: LocalizedError {
        case noCallback
        case couldNotStart

        var errorDescription: String? {
            switch self {
            case .noCallback: String(localized: "The sign-in window closed before finishing. Please try again.")
            case .couldNotStart: String(localized: "We could not open the sign-in window. Please try again.")
            }
        }
    }
}

/// Anchors a system web-authentication sheet to the app's key window. Shared
/// by sign-in and the connector connect flows.
final class WebAuthPresentationContext: NSObject, ASWebAuthenticationPresentationContextProviding {
    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            #if NUPHOS_SHARE_EXTENSION
            return ASPresentationAnchor()
            #elseif os(macOS)
            return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? ASPresentationAnchor()
            #else
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first?.windows.first {
                return window
            }
            // Sign-in is only ever started from a button on screen, so a
            // scene exists; this is the last resort, not a code path.
            guard let scene = scenes.first else {
                preconditionFailure("Sign-in started with no window scene to present from")
            }
            return UIWindow(windowScene: scene)
            #endif
        }
    }
}
