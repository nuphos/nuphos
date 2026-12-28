import Foundation

/// Whether a signed-in account is taken through the mobile onboarding (the cloud tour that claims
/// its free computer) before Home: an account in no workspace, with no pending invitation.
///
/// This follows Desktop (`useWorkspaceTeamsSync`) with one difference. Desktop onboards invited
/// teamless accounts too and lists their invitations inside its onboarding. iOS answers an
/// invitation on Home (`TeamInvitationsBanner`, and the team setup sheet), not during the tour, so an
/// invited account goes Home, where it can join the workspace it was invited to. Like Desktop, invitations that could not be read count as none, so a
/// flaky endpoint never keeps a new user out. Teams that could not be read go Home, unsettled.
/// Foundation and the models only, so `tests/run.sh` checks it without the app.
enum MobileOnboardingGate {
    enum Decision: Equatable {
        case onboard
        /// Back to the free computer: its claim made the team, but the first Bot is still missing.
        case resume
        /// `settle`: the account never needs asking again (it already has a workspace).
        case home(settle: Bool)
    }

    /// `teams`, `pendingInvitations` and `hasBot` are nil when they could not be read. `claiming`:
    /// this device started claiming the account's free computer and never finished the onboarding.
    static func decide(teams: [Team]?, pendingInvitations: Int?, claiming: Bool = false,
                       hasBot: Bool? = nil) -> Decision {
        guard let teams else { return .home(settle: false) }
        guard teams.isEmpty else {
            guard claiming, claimedTeam(in: teams) != nil else { return .home(settle: true) }
            // Ask again next launch when the Bots could not be read.
            guard let hasBot else { return .home(settle: false) }
            return hasBot ? .home(settle: true) : .resume
        }
        // An invitation is answered on Home. Ask again next launch, in case it is declined.
        guard (pendingInvitations ?? 0) == 0 else { return .home(settle: false) }
        return .onboard
    }

    /// The team the free computer belongs to: the first one the account owns.
    static func claimedTeam(in teams: [Team]) -> Team? {
        teams.first { $0.isOwner == true }
    }

    /// The free computer exists only on Nuphos Cloud, so the onboarding is for that server alone.
    /// A local server can stand in, to try the flow against a development backend: Debug builds read
    /// `-onboardingAnyServer YES`, and any build reads `NUPHOS_ONBOARDING_ANY_SERVER=1` from its
    /// environment, which only whoever launches the process can set (the release UI test does).
    enum SignedOutScreen: Equatable {
        /// The animated welcome and its onboarding language. `backToAccount`: adding an account, so it
        /// can return to the account in use.
        case welcome(backToAccount: Bool)
        /// The sign-in form. `backToWelcome`: it was reached from the welcome, which its Back returns to.
        case signIn(backToWelcome: Bool)
    }

    /// Signed out, the animated welcome (with the onboarding language) comes before the sign-in form on
    /// a server that onboards: the first sign-in, after signing out, and adding an account, which may
    /// be new. A self-hosted server opens the sign-in form directly. `signingIn`: the welcome's sign-in
    /// was tapped. `failed`: signed out with a reason (an expired session, no connection), which only
    /// the sign-in form shows.
    static func signedOutScreen(onCloud: Bool, anyServer: Bool, signingIn: Bool, failed: Bool,
                                addingAccount: Bool) -> SignedOutScreen {
        guard onCloud || anyServer else { return .signIn(backToWelcome: false) }
        if signingIn || failed { return .signIn(backToWelcome: true) }
        return .welcome(backToAccount: addingAccount)
    }

    static func anyServer(environment: [String: String] = ProcessInfo.processInfo.environment,
                          defaults: UserDefaults = .standard) -> Bool {
        if environment["NUPHOS_ONBOARDING_ANY_SERVER"] == "1" { return true }
        #if DEBUG
        return defaults.bool(forKey: "onboardingAnyServer")
        #else
        return false
        #endif
    }

    /// One account on one server.
    static func account(origin: URL, userId: String) -> String {
        "\(origin.absoluteString)|\(userId)"
    }

    private static let settledKey = "mobileOnboarding.settled"
    private static let claimingKey = "mobileOnboarding.claiming"

    /// The account started claiming its free computer. That makes its team, so from here on having
    /// a team no longer means the onboarding is done. `settle` ends it.
    static func isClaiming(_ account: String, defaults: UserDefaults = .standard) -> Bool {
        defaults.stringArray(forKey: claimingKey)?.contains(account) == true
    }

    static func beginClaim(_ account: String, defaults: UserDefaults = .standard) {
        guard !isClaiming(account, defaults: defaults) else { return }
        defaults.set((defaults.stringArray(forKey: claimingKey) ?? []) + [account], forKey: claimingKey)
    }

    /// The account finished or skipped the onboarding, or was found to have a workspace.
    static func isSettled(_ account: String, defaults: UserDefaults = .standard) -> Bool {
        defaults.stringArray(forKey: settledKey)?.contains(account) == true
    }

    static func settle(_ account: String, defaults: UserDefaults = .standard) {
        if let claiming = defaults.stringArray(forKey: claimingKey), claiming.contains(account) {
            defaults.set(claiming.filter { $0 != account }, forKey: claimingKey)
        }
        var accounts = defaults.stringArray(forKey: settledKey) ?? []
        guard !accounts.contains(account) else { return }
        accounts.append(account)
        defaults.set(accounts, forKey: settledKey)
    }
}
