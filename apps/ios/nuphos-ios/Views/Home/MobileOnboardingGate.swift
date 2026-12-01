import Foundation

/// Whether a signed-in account is taken through the mobile onboarding (the cloud tour that claims
/// its free computer) before Home. The rule is Desktop's: an account in no workspace, with no
/// pending invitation. Anything else, and any read that did not complete, goes Home.
/// Foundation and the models only, so `tests/run.sh` checks it without the app.
enum MobileOnboardingGate {
    enum Decision: Equatable {
        case onboard
        /// `settle`: the account never needs asking again (it already has a workspace).
        case home(settle: Bool)
    }

    /// `teams` and `pendingInvitations` are nil when they could not be read.
    static func decide(teams: [Team]?, pendingInvitations: Int?) -> Decision {
        guard let teams else { return .home(settle: false) }
        guard teams.isEmpty else { return .home(settle: true) }
        // An invitation is answered on Home. Ask again next launch, in case it is declined.
        guard pendingInvitations == 0 else { return .home(settle: false) }
        return .onboard
    }

    /// One account on one server.
    static func account(origin: URL, userId: String) -> String {
        "\(origin.absoluteString)|\(userId)"
    }

    private static let settledKey = "mobileOnboarding.settled"

    /// The account finished or skipped the onboarding, or was found to have a workspace.
    static func isSettled(_ account: String, defaults: UserDefaults = .standard) -> Bool {
        defaults.stringArray(forKey: settledKey)?.contains(account) == true
    }

    static func settle(_ account: String, defaults: UserDefaults = .standard) {
        var accounts = defaults.stringArray(forKey: settledKey) ?? []
        guard !accounts.contains(account) else { return }
        accounts.append(account)
        defaults.set(accounts, forKey: settledKey)
    }
}
