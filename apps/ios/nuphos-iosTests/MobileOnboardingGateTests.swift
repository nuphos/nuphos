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

        // Claiming the free computer makes the team, so a claim left before the first Bot comes back to it.
        check(Gate.decide(teams: [team], pendingInvitations: 0, claiming: true, hasBot: false) == .resume,
              "A claim left before the first Bot returns to the onboarding instead of an empty Home")
        check(Gate.decide(teams: [member, team], pendingInvitations: 1, claiming: true, hasBot: false) == .resume,
              "Another team or an invitation does not end an unfinished claim")
        check(Gate.decide(teams: [team], pendingInvitations: 0, claiming: true, hasBot: true) == .home(settle: true),
              "A claim whose Bot was made goes Home and is settled")
        check(Gate.decide(teams: [team], pendingInvitations: 0, claiming: true, hasBot: nil) == .home(settle: false),
              "Bots that could not be read go Home, and are asked for again next launch")
        check(Gate.decide(teams: [], pendingInvitations: 0, claiming: true) == .onboard,
              "A claim that never made its team starts the onboarding again")
        check(Gate.decide(teams: [member], pendingInvitations: 0, claiming: true) == .home(settle: true),
              "Someone else's team is not the one the claim made")
        check(Gate.decide(teams: nil, pendingInvitations: 0, claiming: true) == .home(settle: false),
              "Offline during a claim goes Home, unsettled")
        check(Gate.decide(teams: [team], pendingInvitations: 0, claiming: false, hasBot: false) == .home(settle: true),
              "A team with no Bot and no claim on this device stays Home")

        let emptyDefaults = UserDefaults(suiteName: "MobileOnboardingGateTests.any.\(UUID().uuidString)")!
        check(!Gate.anyServer(environment: [:], defaults: emptyDefaults), "Only Nuphos Cloud is onboarded by default")
        check(Gate.anyServer(environment: ["NUPHOS_ONBOARDING_ANY_SERVER": "1"], defaults: emptyDefaults),
              "A launcher can allow a local server, for the release UI test")

        // Signed out, the animated welcome (with the onboarding language) opens every sign-in to Nuphos
        // Cloud: the first, after signing out, and adding an account. A self-hosted server goes to the form.
        func screen(cloud: Bool = true, any: Bool = false, signingIn: Bool = false, failed: Bool = false,
                    adding: Bool = false) -> Gate.SignedOutScreen {
            Gate.signedOutScreen(onCloud: cloud, anyServer: any, signingIn: signingIn, failed: failed,
                                 addingAccount: adding)
        }
        check(screen() == .welcome(backToAccount: false),
              "Signed out of Nuphos Cloud (first launch or after signing out), the welcome opens with nowhere to go back to")
        check(screen(adding: true) == .welcome(backToAccount: true),
              "Adding an account to Nuphos Cloud opens the welcome, which can go back to the account in use")
        check(screen(signingIn: true) == .signIn(backToWelcome: true),
              "The welcome's sign-in opens the form, whose Back returns to the welcome")
        check(screen(signingIn: true, adding: true) == .signIn(backToWelcome: true),
              "Adding an account, the form opened from the welcome also returns to it")
        check(screen(failed: true) == .signIn(backToWelcome: true),
              "Signed out with a reason (expired session, no connection), the form shows it and can go back to the welcome")
        check(screen(cloud: false) == .signIn(backToWelcome: false),
              "A self-hosted server is not onboarded, so it opens the sign-in form with no welcome")
        check(screen(cloud: false, failed: true, adding: true) == .signIn(backToWelcome: false),
              "A self-hosted server never offers the welcome, whatever the state")
        check(screen(cloud: false, any: true) == .welcome(backToAccount: false),
              "A local server standing in for Nuphos Cloud starts at the welcome")

        let cloud = URL(string: "https://api.nuphos.ai")!
        let selfHosted = URL(string: "https://nuphos.example.com")!
        let account = Gate.account(origin: cloud, userId: "u1")
        check(account != Gate.account(origin: selfHosted, userId: "u1"), "The same user on another server is another account")
        check(account != Gate.account(origin: cloud, userId: "u2"), "Another user is another account")

        let suite = "MobileOnboardingGateTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        check(!Gate.isSettled(account, defaults: defaults), "A fresh install has settled nobody")
        check(!Gate.isClaiming(account, defaults: defaults), "A fresh install has no claim under way")
        let other = Gate.account(origin: cloud, userId: "u2")
        Gate.beginClaim(account, defaults: defaults)
        Gate.beginClaim(account, defaults: defaults)
        Gate.beginClaim(other, defaults: defaults)
        check(Gate.isClaiming(account, defaults: defaults), "A started claim is remembered")
        check(!Gate.isSettled(account, defaults: defaults), "Starting a claim settles nothing")
        Gate.settle(account, defaults: defaults)
        Gate.settle(account, defaults: defaults)
        check(Gate.isSettled(account, defaults: defaults), "Settling is remembered")
        check(defaults.stringArray(forKey: "mobileOnboarding.settled")?.count == 1, "Settling twice keeps one entry")
        check(!Gate.isClaiming(account, defaults: defaults), "Settling ends the claim, even one started twice")
        check(Gate.isClaiming(other, defaults: defaults), "Settling one account leaves another's claim")
        check(!Gate.isSettled(Gate.account(origin: cloud, userId: "u2"), defaults: defaults),
              "Settling one account leaves the others")
        print("MobileOnboardingGateTests: all passed")
    }
}
