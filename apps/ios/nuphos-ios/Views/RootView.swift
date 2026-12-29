import SwiftUI

/// Picks the screen for the current auth state.
struct RootView: View {
    @Environment(AuthSession.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    private let stepUp = StepUpPrompt.shared
    @State private var leftApp = false

    var body: some View {
        Group {
            switch session.state {
            case .restoring:
                SplashView()
            case .signedOut, .signingIn:
                #if os(iOS) && !NUPHOS_SHARE_EXTENSION
                // Nuphos Cloud opens with the welcome: first launch, sign-out and adding an account.
                SignedOutEntry().id(session.generation)
                #else
                LoginView().id(session.generation)
                #endif
            case .signedIn(let user):
                if session.aiConsentAccepted {
                    #if os(iOS) && !NUPHOS_SHARE_EXTENSION
                    // A new Nuphos Cloud account is shown the cloud tour first.
                    MobileOnboardingEntry(user: user, token: session.token).id(session.generation)
                    #else
                    HomeView(user: user).id(session.generation)
                    #endif
                } else {
                    AIConsentView(user: user).id(session.generation)
                }
            }
        }
        .background(Theme.canvas.ignoresSafeArea())
        .animation(.easeInOut(duration: 0.25), value: isSignedIn)
        #if os(iOS) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
        .onChange(of: session.generation, initial: true) { _, _ in
            NuphosWatchBridge.shared.clear()
        }
        .onChange(of: session.aiConsentAccepted && session.user != nil && !session.unverified) { _, valid in
            if !valid { NuphosWatchBridge.shared.clear() }
        }
        #endif
        .task { await session.restore() }
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        // This iPhone as a computer follows the signed-in account (off unless the build has the runtime).
        .task(id: "\(session.token ?? "")\n\(session.user?.id ?? "")") {
            ThisIPhone.shared.signedIn(token: session.token, userId: session.user?.id)
            TeamKeyVault.signedIn(token: session.token, userId: session.user?.id)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { TeamKeyVault.appLeft() }
            if phase == .active { TeamKeyVault.appBack() }
        }
        // The device was locked.
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)) { _ in
            TeamKeyVault.drop()
        }
        // Team plans bought in the App Store that billing hasn't confirmed yet.
        .task(id: session.token) {
            if let token = session.token { await PlanShop.deliverUnfinished(token: token) }
        }
        #endif
        // nuphos.ai's "Open in Nuphos" hands the page over as nuphos://open.
        .onOpenURL { PushNotifications.shared.open($0) }
        .onChange(of: scenePhase, initial: true) { _, phase in
            Analytics.shared.setActive(phase == .active)
            if phase == .background { leftApp = true }
            // A Home painted offline checks its token again once the app is back.
            if phase == .active, leftApp {
                leftApp = false
                if session.unverified { Task { await session.restore() } }
            }
            // Saved accounts a launch before the first unlock could not read are read again once open.
            if phase == .active, session.savedAccounts.error != nil, case .signedOut = session.state, !session.addingAccount {
                try? session.savedAccounts.reload()
                if session.savedAccounts.error == nil { Task { await session.restore() } }
            }
        }
        // On iOS, notifications are asked for once Home opens (MobileOnboardingEntry), after AI data
        // sharing and the cloud tour, so the system prompt never covers either.
        #if !os(iOS) || NUPHOS_SHARE_EXTENSION
        .task(id: "\(session.generation)/\(isSignedIn)") {
            if isSignedIn { await session.activatePush() }
        }
        #endif
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        // A request that needs a recent code waits on this sheet (StepUp.swift).
        .onAppear { stepUp.present = presentStepUp }
        #endif
    }

    private var isSignedIn: Bool { session.user != nil }
}

/// Shown while a saved session is being validated on launch, and while a new account is checked
/// for the onboarding.
struct SplashView: View {
    var body: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            VStack(spacing: 20) {
                Image("NuphosMark")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 72, height: 72)
                ProgressView().tint(Theme.muted)
            }
        }
    }
}

#if os(iOS) && !NUPHOS_SHARE_EXTENSION
/// Over whatever is on screen, settings sheets included: a SwiftUI sheet on the
/// root view would not show while another sheet is up.
@MainActor private func presentStepUp(_ prompt: StepUpPrompt) {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive }
    guard var top = scene?.keyWindow?.rootViewController else { return prompt.cancel() }
    while let next = top.presentedViewController { top = next }
    top.present(UIHostingController(rootView: StepUpSheet(prompt: prompt)), animated: true)
}
#endif
