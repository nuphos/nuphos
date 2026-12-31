import SwiftUI

/// Picks the screen for the current auth state.
struct RootView: View {
    @Environment(AuthSession.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    private let stepUp = StepUpPrompt.shared
    @State private var leftApp = false
    #if os(iOS) && !NUPHOS_SHARE_EXTENSION
    /// A page only a computer can show was tapped or handed over, and nothing has said so yet.
    @State private var computerNotice = false
    #endif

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
        .task {
            #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
            if CarVoiceBootstrap.enabled, session === CarVoiceBootstrap.shared.auth {
                await CarVoiceBootstrap.shared.restoreIfNeeded()
                return
            }
            #endif
            await session.restore()
        }
        // The notice was turned off on another device: its answer closes Home, and a call with it.
        .onReceive(NotificationCenter.default.publisher(for: TeamTextTransport.noticeRequired)) { _ in
            #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst) && !NUPHOS_SHARE_EXTENSION
            // The car also handles this notice when there is no phone window.
            if CarVoiceBootstrap.enabled, CarVoiceConnection.shared.connection != nil { return }
            #endif
            if session.aiConsentAccepted { Task { await session.loadAIConsent() } }
        }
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
        .onOpenURL { url in
            if PushNotifications.shared.open(url) { return }
            #if os(iOS) && !NUPHOS_SHARE_EXTENSION
            if needsComputer(url) { computerNotice = true }
            #endif
        }
        #if os(iOS) && !NUPHOS_SHARE_EXTENSION
        // Every screen and sheet opens the links it has no page for through this.
        .environment(\.openURL, OpenURLAction { url in
            guard needsComputer(url) else { return .systemAction }
            computerNotice = true
            return .handled
        })
        // A link that opened the app waits until it is on screen.
        .onChange(of: computerNotice && scenePhase == .active, initial: true) { _, show in
            guard show else { return }
            computerNotice = false
            presentComputerNotice()
        }
        #endif
        .onChange(of: scenePhase, initial: true) { _, phase in
            Analytics.shared.setActive(phase == .active)
            // A usage data choice made offline is sent once the app is back.
            if phase == .active { session.reportUsageData() }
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
        .onAppear { stepUp.present = { presentStepUp($0, email: session.user?.email ?? "") } }
        #endif
    }

    private var isSignedIn: Bool { session.user != nil }

    #if os(iOS) && !NUPHOS_SHARE_EXTENSION
    /// A self-hosted server's account keeps opening nuphos.ai in Safari.
    private func needsComputer(_ url: URL) -> Bool {
        NuphosAPI.baseURL(for: session.token) == NuphosAPI.defaultBaseURL && AppLink.needsComputer(url)
    }
    #endif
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
@MainActor private func topViewController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive }
    guard var top = scene?.keyWindow?.rootViewController else { return nil }
    while let next = top.presentedViewController { top = next }
    return top
}

/// Says where a page the app has no screen for opens.
@MainActor private func presentComputerNotice() {
    let message = String(localized: "Open this in Nuphos on your computer")
    guard let top = topViewController(), (top as? UIAlertController)?.title != message else { return }
    let alert = UIAlertController(title: message, message: nil, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default))
    top.present(alert, animated: true)
}

@MainActor private func presentStepUp(_ prompt: StepUpPrompt, email: String) {
    guard let top = topViewController() else { return prompt.cancel() }
    top.present(UIHostingController(rootView: StepUpSheet(prompt: prompt, email: email)), animated: true)
}
#endif
