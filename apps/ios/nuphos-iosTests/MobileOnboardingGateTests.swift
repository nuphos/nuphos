import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

/// Who is taken through the mobile onboarding after sign-in (#5585): only an account in no
/// workspace with no pending invitation, and never one whose teams could not be read.
enum MobileOnboardingGateTests {
    @Test static func run() {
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
        check(Gate.decide(teams: [], pendingInvitations: nil) == .onboard,
              "Invitations that could not be read count as none, as on Desktop")
        check(Gate.decide(teams: nil, pendingInvitations: nil) == .home(settle: false),
              "Offline goes Home, unsettled")

        let emptyDefaults = UserDefaults(suiteName: "MobileOnboardingGateTests.any.\(UUID().uuidString)")!
        check(!Gate.anyServer(environment: [:], defaults: emptyDefaults), "Only Nuphos Cloud is onboarded by default")
        check(Gate.anyServer(environment: ["NUPHOS_ONBOARDING_ANY_SERVER": "1"], defaults: emptyDefaults),
              "A launcher can allow a local server, for the release UI test")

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
