import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// Who is taken through the mobile onboarding after sign-in (#5585): only an account in no
/// workspace with no pending invitation, and never one whose check did not complete.
@main
enum MobileOnboardingGateTests {
    static func main() {
        let team = Team(id: "t1", name: "Pied Piper", isOwner: true)
        let member = Team(id: "t2", name: "Hooli", isOwner: false, role: "EDITOR")
        typealias Gate = MobileOnboardingGate

        check(Gate.decide(teams: [], pendingInvitations: 0) == .onboard,
              "A new account (no workspace, no invitation) is onboarded")
        check(Gate.decide(teams: [team], pendingInvitations: 0) == .home(settle: true),
              "An owner of a workspace goes Home and is never asked again")
        check(Gate.decide(teams: [member], pendingInvitations: 2) == .home(settle: true),
              "A member of someone else's workspace goes Home and is settled")
        check(Gate.decide(teams: [], pendingInvitations: 1) == .home(settle: false),
              "An invited account goes Home to answer the invitation, and is checked again later")
        check(Gate.decide(teams: nil, pendingInvitations: 0) == .home(settle: false),
              "Teams that could not be read go Home, unsettled")
        check(Gate.decide(teams: [], pendingInvitations: nil) == .home(settle: false),
              "Invitations that could not be read go Home, unsettled")
        check(Gate.decide(teams: nil, pendingInvitations: nil) == .home(settle: false),
              "Offline goes Home, unsettled")

        let cloud = URL(string: "https://api.nuphos.ai")!
        let selfHosted = URL(string: "https://nuphos.example.com")!
        let account = Gate.account(origin: cloud, userId: "u1")
        check(account != Gate.account(origin: selfHosted, userId: "u1"), "The same user on another server is another account")
        check(account != Gate.account(origin: cloud, userId: "u2"), "Another user is another account")

        let suite = "MobileOnboardingGateTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        check(!Gate.isSettled(account, defaults: defaults), "A fresh install has settled nobody")
        Gate.settle(account, defaults: defaults)
        Gate.settle(account, defaults: defaults)
        check(Gate.isSettled(account, defaults: defaults), "Settling is remembered")
        check(defaults.stringArray(forKey: "mobileOnboarding.settled")?.count == 1, "Settling twice keeps one entry")
        check(!Gate.isSettled(Gate.account(origin: cloud, userId: "u2"), defaults: defaults),
              "Settling one account leaves the others")
        print("MobileOnboardingGateTests: all passed")
    }
}
