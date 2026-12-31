import Foundation

/// The launch check opens Home from the cache and asks `/auth/me` behind it,
/// so its answer can arrive after the user has signed out or in again.
@main @MainActor struct AuthSessionTests {
    static func main() async {
        await aCachedHomeReceivesVerifiedSharingOwner()
        await aSignInReportsTheUsageDataChoice()
        await newIdentityWaitsForPushCleanup()
        await aLateConsentCannotGrantAnotherAccount()
        await anOlderNoticeFromTheBackendStillLetsTheUserAgree()
        await localFilesAreClearedWithTheDrafts()
        await theWidgetIsClearedWithTheDrafts()
        await aChoiceMadeWhileLoadingStands()
        await aLateRefreshCannotOverwriteAnotherAccount()
        await expiredSelectionKeepsOtherAccounts()
        await addingAndCancelingPreservesTheOriginalSession()
        await aLateRejectionKeepsANewSignIn()
        await aLateSuccessKeepsANewSharedSignIn()
        await aLateRejectionAfterSignOutStaysSignedOut()
        await aLateFailureAfterSignOutShowsNoError()
        await aLateAnswerAfterSignOutStaysSignedOut()
        await aSignInWithTwoFactorWaitsForTheCode()
        await aSavedAccountOpensHomeFromTheCache()
        await aSavedAccountStaysOpenOffline()
        await anOfflineLaunchClearsWhenTheCheckPasses()
        await aRejectedSavedAccountSignsOut()
        await anotherAccountsCacheIsNotShown()
        await aLaunchBeforeTheFirstUnlockRestoresOnceUnlocked()
        await aSignInAfterTheFirstUnlockKeepsSavedAccounts()
        await aLockedRegistryRefusesASignInWithItsReason()
        await aSignInThatCannotFinishThrowsToTheCodeScreen()
        print("Auth session launch check passed")
    }

    /// A launch before the first unlock cannot read the saved accounts. The next
    /// restore reads them again rather than keeping the failure until a relaunch (#7035).
    private static func aLaunchBeforeTheFirstUnlockRestoresOnceUnlocked() async {
        Keychain.items = [:]
        LaunchCache.user = nil
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        await signIn(AuthSession(), as: "alice")
        Keychain.loadFailure = URLError(.noPermissionsToReadFile)
        let session = AuthSession()
        await session.restore()
        precondition(session.state == .signedOut(error: nil) && session.savedAccounts.error != nil)
        Keychain.loadFailure = nil
        await session.restore()
        precondition(session.savedAccounts.error == nil)
        precondition(session.user?.id == "u-alice", "the saved account opens once the Keychain can be read")
        precondition(session.token == "alice")
    }

    private static func aSignInAfterTheFirstUnlockKeepsSavedAccounts() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        await signIn(AuthSession(), as: "alice")
        Keychain.loadFailure = URLError(.noPermissionsToReadFile)
        let session = AuthSession()
        Keychain.loadFailure = nil
        await signIn(session, as: "bob")
        precondition(session.user?.id == "u-bob", "a sign-in after the unlock must not be refused")
        precondition(session.savedAccounts.accounts.count == 2, "a sign-in after the unlock must keep the saved accounts")
    }

    private static func aSignInReportsTheUsageDataChoice() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        Analytics.shared.usageDataChoice = (false, "installation")
        AccountAPI.usageData = []
        await signIn(AuthSession(), as: "alice")
        while AccountAPI.usageData.isEmpty { await Task.yield() }
        precondition(AccountAPI.usageData.first == "alice installation false", "an earlier choice is sent on sign-in")
        Analytics.shared.usageDataChoice = nil
    }

    private static func aLockedRegistryRefusesASignInWithItsReason() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        await signIn(AuthSession(), as: "alice")
        let saved = Keychain.items
        Keychain.loadFailure = URLError(.noPermissionsToReadFile)
        let session = AuthSession()
        AccountAPI.signInToken = "bob"
        var refusal: Error?
        do { try await session.emailSignIn(email: "bob@example.com", credential: "123456", password: false) } catch { refusal = error }
        Keychain.loadFailure = nil
        let reason = session.savedAccounts.error
        precondition(reason != nil && refusal?.localizedDescription == reason, "the sign-in must fail with why the accounts cannot be read")
        precondition(session.state == .signedOut(error: reason))
        precondition(session.user == nil)
        precondition(Keychain.items == saved, "an unreadable registry must not be overwritten")
    }

    /// The code is spent once `/auth/email/verify-code` answers, so a failure after it
    /// must reach the code screen rather than leave the code there to send again (#7035).
    private static func aSignInThatCannotFinishThrowsToTheCodeScreen() async {
        Keychain.items = [:]
        NuphosAPI.me = { _ in throw URLError(.notConnectedToInternet) }
        let session = AuthSession()
        AccountAPI.signInToken = "dave"
        var refusal: Error?
        do { try await session.emailSignIn(email: "dave@example.com", credential: "123456", password: false) } catch { refusal = error }
        precondition((refusal as? URLError)?.code == .notConnectedToInternet, "the completion failure must reach the caller")
        precondition(session.state == .signedOut(error: refusal?.localizedDescription))
        precondition(session.token == nil && session.savedAccounts.accounts.isEmpty)
    }

    private static func newIdentityWaitsForPushCleanup() async {
        Keychain.items = [:]
        var readBob = false
        NuphosAPI.me = { token in
            if token == "bob" { readBob = true }
            return NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "")
        }
        let session = AuthSession()
        await signIn(session, as: "alice")
        let alice = session.savedAccounts.active!.id
        var release: CheckedContinuation<Void, Never>?
        PushNotifications.shared.activation = { _ in await withCheckedContinuation { release = $0 } }
        let pushing = Task { await session.activatePush() }
        while release == nil { await Task.yield() }
        session.addAccount()
        precondition(!PushNotifications.shared.routingEnabled)
        let adding = Task { await signIn(session, as: "bob") }
        while !readBob { await Task.yield() }
        precondition(session.user == nil)
        precondition(session.savedAccounts.active?.id == alice)
        release?.resume()
        await pushing.value
        await adding.value
        precondition(session.user?.id == "u-bob")
        precondition(!PushNotifications.shared.routingEnabled)
        PushNotifications.shared.activation = nil
    }

    private static func aLateConsentCannotGrantAnotherAccount() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        await signIn(session, as: "alice")
        let alice = session.savedAccounts.active!.id
        session.addAccount()
        await signIn(session, as: "bob")
        let bob = session.savedAccounts.active!.id
        await session.selectAccount(alice)
        var answer: CheckedContinuation<AccountAPI.Consent, Error>?
        AccountAPI.consentReply = { token in
            if token == "alice" { return try await withCheckedThrowingContinuation { answer = $0 } }
            return .init(version: AccountAPI.aiConsentVersion, accepted: false)
        }
        let pending = Task { await session.loadAIConsent() }
        while answer == nil { await Task.yield() }
        await session.selectAccount(bob)
        precondition(!session.aiConsentAccepted)
        answer?.resume(returning: .init(version: AccountAPI.aiConsentVersion, accepted: true))
        await pending.value
        precondition(!session.aiConsentAccepted)
        precondition(session.user?.id == "u-bob")
        AccountAPI.consentReply = nil
    }

    /// A backend older than this build asks about the notice it knows. Answering
    /// about that notice is the only way through, so the app must send it back
    /// rather than hold out for the one it ships (#4853).
    private static func anOlderNoticeFromTheBackendStillLetsTheUserAgree() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        await signIn(session, as: "alice")
        let older = "2026-09-28"
        precondition(older != AccountAPI.aiConsentVersion)
        AccountAPI.consentReply = { _ in .init(version: older, accepted: false) }
        await session.loadAIConsent()
        precondition(session.aiConsentVersion == older)
        precondition(!session.aiConsentAccepted)
        AccountAPI.consentReply = { _ in .init(version: older, accepted: true) }
        try! await session.setAIConsent(accepted: true)
        precondition(AccountAPI.sentConsent?["version"] as? String == older)
        precondition(session.aiConsentAccepted)
        AccountAPI.consentReply = nil
        AccountAPI.sentConsent = nil
    }

    private static func localFilesAreClearedWithTheDrafts() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        await signIn(session, as: "alice")
        AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: false) }
        let clears = TransferFiles.clears
        let forgets = BotShareSuggestions.forgets
        try! await session.setAIConsent(accepted: false)
        precondition(TransferFiles.clears == clears + 1, "local files are cleared with the drafts")
        precondition(BotShareSuggestions.forgets == forgets + 1, "share suggestions are cleared with the drafts")

        // The same choice made on another device.
        AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: true) }
        try! await session.setAIConsent(accepted: true)
        LaunchCache.user = .init(user: session.user!, aiConsentVersion: AccountAPI.aiConsentVersion)
        let kept = (ComposerDrafts.clears, TransferFiles.clears, BotShareSuggestions.forgets)
        await session.loadAIConsent()
        precondition(session.aiConsentAccepted && LaunchCache.user != nil
            && (ComposerDrafts.clears, TransferFiles.clears, BotShareSuggestions.forgets) == kept, "an accepted answer keeps them")
        AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: false) }
        await session.loadAIConsent()
        precondition(ComposerDrafts.clears == kept.0 + 1, "a loaded answer clears the drafts")
        precondition(LaunchCache.user == nil, "a loaded answer clears the launch cache")
        precondition(TransferFiles.clears == kept.1 + 1, "a loaded answer clears local files")
        precondition(BotShareSuggestions.forgets == kept.2 + 1, "a loaded answer clears share suggestions")

        // The answer after an update that shows a new notice: not agreed to yet, not turned off.
        await session.loadAIConsent()
        precondition(ComposerDrafts.clears == kept.0 + 1, "a notice not agreed to yet keeps the drafts")
        AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: false, declined: true) }
        await session.loadAIConsent()
        precondition((ComposerDrafts.clears, TransferFiles.clears, BotShareSuggestions.forgets) == (kept.0 + 2, kept.1 + 2, kept.2 + 2),
            "an answer that it was turned off clears local data, whatever was known before")
        AccountAPI.consentReply = nil
        AccountAPI.sentConsent = nil
    }

    private static func aChoiceMadeWhileLoadingStands() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        for choice in [false, true] {
            let session = AuthSession()
            await signIn(session, as: "alice")
            AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: !choice) }
            await session.loadAIConsent()
            var answer: CheckedContinuation<AccountAPI.Consent, Error>?
            AccountAPI.consentReply = { _ in try await withCheckedThrowingContinuation { answer = $0 } }
            let loading = Task { await session.loadAIConsent() }
            while answer == nil { await Task.yield() }
            AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: choice) }
            try! await session.setAIConsent(accepted: choice)
            answer!.resume(returning: .init(version: AccountAPI.aiConsentVersion, accepted: !choice))
            await loading.value
            precondition(session.aiConsentAccepted == choice, "the choice stands: \(choice)")
        }
        AccountAPI.consentReply = nil
        AccountAPI.sentConsent = nil
    }

    private static let widgetBots = [BotWidgetSnapshot.Bot(teamId: "t", sessionId: "ada", botId: "ada", name: "Ada", avatar: nil,
                                                           avatarBackground: nil, runtime: nil, lastActiveAt: .distantPast, lastMessage: "Done", state: .read)]

    /// Permission withdrawn in the app, then an answer that says it was withdrawn elsewhere.
    private static func theWidgetIsClearedWithTheDrafts() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        await signIn(session, as: "alice")
        BotWidgetSnapshot.write(bots: widgetBots)
        await session.loadAIConsent()
        precondition(session.aiConsentAccepted && BotWidgetSnapshot.load()?.bots == widgetBots, "sharing data keeps the widget's Bots")
        AccountAPI.consentReply = { _ in .init(version: AccountAPI.aiConsentVersion, accepted: false) }
        try! await session.setAIConsent(accepted: false)
        precondition(BotWidgetSnapshot.load() == nil, "the widget is cleared with the drafts")
        BotWidgetSnapshot.write(bots: widgetBots)
        await session.loadAIConsent()
        precondition(BotWidgetSnapshot.load() == nil, "an answer without permission clears the widget")
        AccountAPI.consentReply = nil
        AccountAPI.sentConsent = nil
    }

    private static func aSignInWithTwoFactorWaitsForTheCode() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        AccountAPI.mfaChallenge = "challenge"
        await signIn(session, as: "carol")
        precondition(session.user == nil)
        precondition(session.mfaChallenge?.token == "challenge")
        precondition(session.savedAccounts.active == nil)

        var refused = false
        do { try await session.verifyMfa(code: "000000") } catch { refused = true }
        precondition(refused && session.user == nil && session.mfaChallenge != nil)

        try? await session.verifyMfa(code: "654321")
        precondition(session.user?.id == "u-carol")
        precondition(session.mfaChallenge == nil)
        AccountAPI.mfaChallenge = nil
    }

    private static func signIn(_ session: AuthSession, as name: String) async {
        AccountAPI.signInToken = name
        try? await session.emailSignIn(email: "\(name)@example.com", credential: "123456", password: false)
    }

    private static func aLateRefreshCannotOverwriteAnotherAccount() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        await signIn(session, as: "alice")
        let alice = session.savedAccounts.active!.id
        session.addAccount()
        await signIn(session, as: "bob")
        let bob = session.savedAccounts.active!.id
        await session.selectAccount(alice)
        var answer: CheckedContinuation<NuphosUser, Error>?
        NuphosAPI.me = { token in
            if token == "alice" { return try await withCheckedThrowingContinuation { answer = $0 } }
            return NuphosUser(id: "u-bob", email: "", name: "", username: "", avatarURL: "")
        }
        let pending = Task { await session.refreshUser() }
        while answer == nil { await Task.yield() }
        await session.selectAccount(bob)
        answer?.resume(returning: NuphosUser(id: "u-alice", email: "", name: "Late Alice", username: "", avatarURL: ""))
        await pending.value
        precondition(session.user?.id == "u-bob")
        precondition(session.savedAccounts.active?.id == bob)
    }

    private static func expiredSelectionKeepsOtherAccounts() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        let session = AuthSession()
        await signIn(session, as: "alice")
        let alice = session.savedAccounts.active!.id
        session.addAccount()
        await signIn(session, as: "bob")
        let bob = session.savedAccounts.active!.id
        NuphosAPI.me = { token in
            if token == "alice" { throw NuphosAPI.Failure.unauthorized }
            return NuphosUser(id: "u-bob", email: "", name: "", username: "", avatarURL: "")
        }
        await session.selectAccount(alice)
        precondition(session.token == nil)
        precondition(session.savedAccounts.accounts.count == 2)
        precondition(session.savedAccounts.accounts.first { $0.id == alice }?.token == nil)
        await session.selectAccount(bob)
        precondition(session.token == "bob")
        session.removeAccount(alice)
        precondition(session.token == "bob")
        precondition(session.savedAccounts.accounts.count == 1)
    }

    private static func addingAndCancelingPreservesTheOriginalSession() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        Keychain.items = [:]
        let session = AuthSession()
        AccountAPI.signInToken = "alice"
        try? await session.emailSignIn(email: "a@example.com", credential: "123456", password: false)
        precondition(SharedShareSession.publishedToken == "alice")
        session.addAccount()
        precondition(SharedShareSession.publishedToken == nil, "adding an account must revoke the prior share identity")
        precondition(session.token == nil)
        precondition(session.savedAccounts.accounts.count == 1)
        await session.cancelAddAccount()
        precondition(session.token == "alice")
        session.addAccount()
        AccountAPI.signInToken = "bob"
        try? await session.emailSignIn(email: "b@example.com", credential: "123456", password: false)
        precondition(session.savedAccounts.accounts.count == 2)
        let alice = session.savedAccounts.accounts.first { $0.user.id == "u-alice" }!
        await session.selectAccount(alice.id)
        precondition(session.token == "alice")
        precondition(session.user?.id == "u-alice")
        precondition(SharedShareSession.publishedToken == "alice", "switching accounts must publish the verified share identity")
        let forgets = BotShareSuggestions.forgets
        session.signOut()
        precondition(SharedShareSession.publishedToken == nil)
        precondition(BotShareSuggestions.forgets > forgets, "signing out must drop the share sheet's Bot suggestions")
    }

    private static let cached = NuphosUser(id: "u-old", email: "", name: "Old", username: "", avatarURL: "")

    /// Starts a launch with a saved token and a cached user; the returned
    /// closure answers its `/auth/me`.
    private static func launch(_ session: AuthSession) async -> (Result<NuphosUser, Error>) async -> Void {
        SharedShareSession.publishedToken = nil
        Keychain.items = [AuthSession.tokenKey: "old"]
        LaunchCache.user = .init(user: cached, aiConsentVersion: AccountAPI.aiConsentVersion)
        var answer: CheckedContinuation<NuphosUser, Error>?
        NuphosAPI.me = { token in
            guard token == "old" else { return NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
            return try await withCheckedThrowingContinuation { answer = $0 }
        }
        let restoring = Task { await session.restore() }
        while answer == nil { await Task.yield() }
        precondition(session.state == .signedIn(cached)) // Home is open from the cache.
        return { result in
            answer?.resume(with: result)
            await restoring.value
        }
    }

    private static func aCachedHomeReceivesVerifiedSharingOwner() async {
        let session = AuthSession()
        let reply = await launch(session)
        // This is the same cached signed-in state that lets Home create its store.
        precondition(session.user?.id == cached.id)
        precondition(session.sharingLoginID == nil)
        await reply(.success(cached))
        precondition(session.sharingLoginID != nil)
        precondition(SharedShareSession.publishedToken == "old")
    }

    private static func aLateRejectionKeepsANewSignIn() async {
        Keychain.items = [:]
        let session = AuthSession()
        let reply = await launch(session)
        session.signOut()
        AccountAPI.signInToken = "new"
        try? await session.emailSignIn(email: "a@example.com", credential: "123456", password: false)
        precondition(session.token == "new")
        await reply(.failure(NuphosAPI.Failure.unauthorized))
        precondition(session.token == "new")
        precondition(session.savedAccounts.active?.token == "new")
        precondition(session.user?.id == "u-new")
        precondition(SharedShareSession.publishedToken == "new")
    }

    private static func aLateSuccessKeepsANewSharedSignIn() async {
        Keychain.items = [:]
        let session = AuthSession()
        let reply = await launch(session)
        session.signOut()
        AccountAPI.signInToken = "new"
        try? await session.emailSignIn(email: "a@example.com", credential: "123456", password: false)
        precondition(SharedShareSession.publishedToken == "new")
        await reply(.success(cached))
        precondition(session.token == "new")
        precondition(session.user?.id == "u-new")
        precondition(SharedShareSession.publishedToken == "new", "late restore must not replace the new shared sign-in")
    }

    private static func aLateRejectionAfterSignOutStaysSignedOut() async {
        Keychain.items = [:]
        let session = AuthSession()
        let reply = await launch(session)
        let clears = TransferFiles.clears
        session.signOut()
        precondition(LaunchCache.user == nil)
        precondition(TransferFiles.clears == clears + 1, "sign-out drops downloaded attachments")
        await reply(.failure(NuphosAPI.Failure.unauthorized))
        precondition(session.state == .signedOut(error: nil))
    }

    private static func aLateFailureAfterSignOutShowsNoError() async {
        Keychain.items = [:]
        let session = AuthSession()
        let reply = await launch(session)
        session.signOut()
        await reply(.failure(URLError(.notConnectedToInternet)))
        precondition(session.state == .signedOut(error: nil))
    }

    private static func aLateAnswerAfterSignOutStaysSignedOut() async {
        Keychain.items = [:]
        let session = AuthSession()
        let reply = await launch(session)
        session.signOut()
        await reply(.success(cached))
        precondition(session.state == .signedOut(error: nil))
        precondition(session.user == nil)
        precondition(SharedShareSession.publishedToken == nil, "late restore must not resurrect shared sign-in")
    }

    /// Signs `name` in and starts a fresh launch for it: the saved account, its cached
    /// user, and an `/auth/me` that waits for the returned closure.
    private static func relaunch(as name: String) async -> (AuthSession, (Result<NuphosUser, Error>) async -> Void) {
        Keychain.items = [:]
        LaunchCache.user = nil
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        await signIn(AuthSession(), as: name)
        var answer: CheckedContinuation<NuphosUser, Error>?
        NuphosAPI.me = { _ in try await withCheckedThrowingContinuation { answer = $0 } }
        let session = AuthSession()
        let restoring = Task { await session.restore() }
        while answer == nil { await Task.yield() }
        return (session, { result in
            answer?.resume(with: result)
            await restoring.value
        })
    }

    private static func aSavedAccountOpensHomeFromTheCache() async {
        let (session, reply) = await relaunch(as: "alice")
        precondition(session.user?.id == "u-alice", "a saved account must open Home before /auth/me answers")
        precondition(session.token == "alice")
        await reply(.success(NuphosUser(id: "u-alice", email: "", name: "Alice", username: "", avatarURL: "")))
        precondition(session.user?.name == "Alice", "the verified user replaces the cached one")
        precondition(SharedShareSession.publishedToken == "alice")
    }

    private static func aSavedAccountStaysOpenOffline() async {
        let (session, reply) = await relaunch(as: "alice")
        await reply(.failure(URLError(.notConnectedToInternet)))
        precondition(session.user?.id == "u-alice", "going offline must not sign a cached account out")
        precondition(session.token == "alice")
        precondition(LaunchCache.user != nil, "going offline must keep the cache")
        // Back in the app, the unchecked token is checked again and a rejection signs out.
        precondition(session.unverified, "an offline launch must leave the token to check again")
        NuphosAPI.me = { _ in throw NuphosAPI.Failure.unauthorized }
        await session.restore()
        precondition(session.state == .signedOut(error: "This account's session expired. Sign in again."))
        precondition(!session.unverified)
    }

    private static func anOfflineLaunchClearsWhenTheCheckPasses() async {
        let (session, reply) = await relaunch(as: "alice")
        await reply(.failure(URLError(.notConnectedToInternet)))
        precondition(session.unverified, "an offline launch must leave the token to check again")
        // Back in the app and online, the token is still valid: stay signed in and stop re-checking.
        NuphosAPI.me = { _ in NuphosUser(id: "u-alice", email: "", name: "Alice", username: "", avatarURL: "") }
        await session.restore()
        precondition(session.user?.name == "Alice", "a passing check keeps the account and takes the verified user")
        precondition(session.token == "alice")
        precondition(!session.unverified, "a passing check clears unverified")
        precondition(LaunchCache.user != nil, "a passing check keeps the cache")
        print("valid-token recheck passed")
    }

    private static func aRejectedSavedAccountSignsOut() async {
        let (session, reply) = await relaunch(as: "alice")
        BotWidgetSnapshot.write(bots: widgetBots)
        await reply(.failure(NuphosAPI.Failure.unauthorized))
        precondition(session.state == .signedOut(error: "This account's session expired. Sign in again."))
        precondition(session.token == nil)
        precondition(session.savedAccounts.accounts.first?.token == nil, "the rejected token must be forgotten")
        precondition(LaunchCache.user == nil, "a rejected account's cache must go")
        precondition(BotWidgetSnapshot.load() == nil, "a rejected account's widget is cleared")
    }

    private static func anotherAccountsCacheIsNotShown() async {
        Keychain.items = [:]
        NuphosAPI.me = { token in NuphosUser(id: "u-\(token)", email: "", name: "", username: "", avatarURL: "") }
        await signIn(AuthSession(), as: "alice")
        LaunchCache.user = .init(user: cached, aiConsentVersion: AccountAPI.aiConsentVersion)
        var answer: CheckedContinuation<NuphosUser, Error>?
        NuphosAPI.me = { _ in try await withCheckedThrowingContinuation { answer = $0 } }
        let session = AuthSession()
        let restoring = Task { await session.restore() }
        while answer == nil { await Task.yield() }
        precondition(session.user == nil, "another account's cached user must not open Home")
        answer?.resume(returning: NuphosUser(id: "u-alice", email: "", name: "", username: "", avatarURL: ""))
        await restoring.value
        precondition(session.user?.id == "u-alice")
    }
}
