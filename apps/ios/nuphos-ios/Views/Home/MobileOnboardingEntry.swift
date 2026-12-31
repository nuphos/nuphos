#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import SwiftUI

/// What a signed-in account sees once it has agreed to AI data sharing: Home, or first the cloud
/// tour that claims its free computer, for a new Nuphos Cloud account (`MobileOnboardingGate`).
/// AI data sharing is asked before this, by RootView, so the tour never asks again.
/// An account that already has a team, or whose check cannot complete, goes straight Home. One
/// that left after claiming the computer but before its first Bot returns to the claim.
struct MobileOnboardingEntry: View {
    private enum Phase: Equatable {
        case checking, home
        case onboarding(resuming: Bool)
    }

    @Environment(AuthSession.self) private var session
    let user: NuphosUser
    @State private var phase: Phase
    @State private var firstBotChat: PushTarget?
    @AppStorage(OnboardingLanguage.preferenceKey) private var onboardingLanguage = ""

    init(user: NuphosUser, token: String?) {
        self.user = user
        _phase = State(initialValue: Self.knownPhase(user: user, token: token) ?? .checking)
    }

    var body: some View {
        Group {
            switch phase {
            case .checking:
                SplashView().accessibilityIdentifier("onboarding.checking")
            case .onboarding(let resuming):
                CloudOnboardingTour(more: { moreMenu }, onFinish: { finish(nil) }, session: session,
                                    onOpenBot: { finish($0) }, resuming: resuming,
                                    onClaim: { if let account { MobileOnboardingGate.beginClaim(account) } })
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("onboarding.tour")
                    .transformEnvironment(\.locale) { locale in
                        if let picked = OnboardingLanguage.picked(onboardingLanguage) { locale = picked }
                    }
            case .home:
                HomeView(user: user, firstBotChat: firstBotChat)
                    // Only now, past AI data sharing and the tour, so the system prompt covers neither.
                    .task { await session.activatePush() }
            }
        }
        .animation(.easeOut(duration: 0.25), value: phase)
        .task {
            guard phase == .checking else { return }
            phase = await check()
        }
    }

    // MARK: Deciding

    static func canOpenCarWorkspace(user: NuphosUser, token: String) -> Bool {
        if case .home? = knownPhase(user: user, token: token) { return true }
        return false
    }

    /// Home without a network read: a server with no free computer, an account already settled,
    /// or one whose last launch showed a workspace.
    private static func knownPhase(user: NuphosUser, token: String?) -> Phase? {
        guard let token else { return .home }
        let origin = NuphosAPI.baseURL(for: token)
        guard origin == NuphosAPI.defaultBaseURL || MobileOnboardingGate.anyServer() else { return .home }
        let account = MobileOnboardingGate.account(origin: origin, userId: user.id)
        if MobileOnboardingGate.isSettled(account) { return .home }
        // A claim left halfway has a team, and maybe a cached Home, but no Bot yet: ask.
        if MobileOnboardingGate.isClaiming(account) { return nil }
        if let cached = LaunchCache.read(LaunchCache.Agents.self),
           cached.accountKey == LaunchCache.accountKey(token) {
            MobileOnboardingGate.settle(account)
            return .home
        }
        return nil
    }

    private var account: String? {
        guard let token = session.token else { return nil }
        return MobileOnboardingGate.account(origin: NuphosAPI.baseURL(for: token), userId: user.id)
    }

    /// Short timeouts: an existing account waits on this once, and a slow answer goes Home.
    private func check() async -> Phase {
        guard let token = session.token, let account else { return .home }
        async let teams = try? NuphosAPI.teams(token: token, timeout: 10)
        async let invitations = try? NuphosAPI.pendingInvitations(token: token, timeout: 10)
        let claiming = MobileOnboardingGate.isClaiming(account)
        var hasBot: Bool?
        if claiming, let team = MobileOnboardingGate.claimedTeam(in: await teams ?? []) {
            let bots = try? await NuphosAPI.conversations(token: token, teamId: team.id, limit: 1, bots: true)
            hasBot = bots.map { !$0.conversations.isEmpty }
        }
        let decision = MobileOnboardingGate.decide(teams: await teams, pendingInvitations: await invitations?.count,
                                                   claiming: claiming, hasBot: hasBot)
        guard !Task.isCancelled, session.token == token else { return .home }
        switch decision {
        case .onboard:
            return .onboarding(resuming: false)
        case .resume:
            return .onboarding(resuming: true)
        case .home(let settle):
            if settle { MobileOnboardingGate.settle(account) }
            return .home
        }
    }

    /// Finishing the tour, or choosing the person's own computer, settles it for this account.
    private func finish(_ target: PushTarget?) {
        if let account { MobileOnboardingGate.settle(account) }
        firstBotChat = target
        phase = .home
    }

    // MARK: Chrome

    private var moreMenu: some View {
        Menu {
            // Back to sign-in, where another account can be used: not destructive, so not red.
            Button {
                session.signOut()
            } label: {
                Label("Switch account", image: "lucide-log-out")
            }
            Divider()
            // Shown as the menu's quiet footer, for support.
            Text("Nuphos \(versionLabel)")
        } label: {
            LucideIcon("ellipsis")
        }
        .accessibilityLabel("More")
    }

    private var versionLabel: String {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? "—"
        let build = info["CFBundleVersion"] as? String ?? "—"
        return "\(version) (\(build))"
    }
}
#endif
