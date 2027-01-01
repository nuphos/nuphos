import SwiftUI

 #if !NUPHOS_SHARE_EXTENSION
@main
struct NuphosApp: App {
    #if canImport(UIKit)
    @UIApplicationDelegateAdaptor(PushAppDelegate.self) private var pushDelegate
    #endif
    #if os(iOS) && canImport(CarPlay) && !targetEnvironment(macCatalyst)
    @State private var session = CarVoiceBootstrap.enabled ? CarVoiceBootstrap.shared.auth : AuthSession()
    #else
    @State private var session = AuthSession()
    #endif

    #if DEBUG
    init() {
        PreviewIsolation.installIfPreview()
        #if canImport(UIKit)
        // `-no-animations`: UI tests wait for the app to go idle after each tap, and an
        // animating toolbar menu could keep them waiting a full minute.
        if CommandLine.arguments.contains("-no-animations") { UIView.setAnimationsEnabled(false) }
        #endif
        // `-open-links <url>…`: open each link as if tapped, two seconds apart from
        // launch. A link tapped at launch waits for the workspace, not for its lists.
        if let i = CommandLine.arguments.firstIndex(of: "-open-links") {
            let links = CommandLine.arguments[(i + 1)...].prefix { !$0.hasPrefix("-") }.compactMap(URL.init(string:))
            Task { @MainActor in
                for link in links {
                    try? await Task.sleep(for: .seconds(2))
                    PushNotifications.shared.open(link)
                }
            }
        }
    }
    #endif

    var body: some Scene {
        WindowGroup {
            content.modifier(AppThemeModifier())
        }
        .commands { NewChatCommand() }
    }

    @ViewBuilder private var content: some View {
            #if DEBUG && os(iOS)
            if CommandLine.arguments.contains("-consent-debug") {
                AIConsentView(user: .preview, previewAgree: {}).environment(session)
            } else if CommandLine.arguments.contains("-sticker-debug") {
                StickerPeelDebug()
            } else if CommandLine.arguments.contains("-connect-ai-direct") {
                // The Connect AI step on its own, for the blocked and load-failed states (ConnectAIRequiredUITests).
                let free = RuntimeInstance(id: "local_preview_box1_opencode", provider: .opencode, label: "OpenCode", status: .active, kind: "local", local: nil)
                NavigationStack { ConnectAIStep(team: .preview, deviceId: "box1", free: free, onContinue: { _ in }) }
                    .environment(session).task { await session.restore() }
            } else if CommandLine.arguments.contains("-cloud-tour") {
                if ProcessInfo.processInfo.environment["NUPHOS_PREVIEW_RESPONSES"] != nil {
                    // With a fixture the tour gets a session, so the claim and the Connect AI step are
                    // answered by `NUPHOS_PREVIEW_RESPONSES` (ConnectAIRequiredUITests).
                    CloudOnboardingTour(more: { EmptyView() }, session: session)
                        .environment(session).task { await session.restore() }
                } else {
                    // No fixture: no session, so nothing can reach a real backend or a saved account.
                    CloudOnboardingTour(more: { EmptyView() })
                }
            } else if CommandLine.arguments.contains("-mobile-onboarding")
                        || UserDefaults.standard.bool(forKey: "previewMobileOnboarding") {
                MobileOnboardingPreview()
            } else if CommandLine.arguments.contains("-scroll-regression") {
                TranscriptRegressionScreen()
            } else if CommandLine.arguments.contains("-preview-desktop") {
                // With `-apiBaseURL http://127.0.0.1:<port>` pointing at a fixture desktop server.
                PreviewDesktop()
            } else {
                RootView()
                    .environment(session)
            }
            #else
            RootView()
                .environment(session)
            #endif
    }
}

#endif

extension FocusedValues {
    /// Opens the new-chat composer in the focused window.
    @Entry var newChat: (() -> Void)?
}

/// ⌘N, listed in the menu bar.
private struct NewChatCommand: Commands {
    @FocusedValue(\.newChat) private var newChat

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Task") { newChat?() }
                .keyboardShortcut("n")
                .disabled(newChat == nil)
        }
    }
}

#if DEBUG && os(iOS) && !NUPHOS_SHARE_EXTENSION
/// A stand-in conversation with its desktop open, presented as HomeView presents one: beside the
/// conversation where the window is wide, else full screen, with "Open desktop" once it is closed.
private struct PreviewDesktop: View {
    @State private var desktop: DesktopSession? = Self.make()
    @State private var desktopOpen = false
    @Environment(\.horizontalSizeClass) private var sizeClass

    private static func make() -> DesktopSession { DesktopSession(teamId: "preview", sessionId: "preview", token: "preview") }

    var body: some View {
        NavigationSplitView(columnVisibility: NavigationSplitViewVisibility.home(desktopOpen: desktopOpen), preferredCompactColumn: .constant(.detail)) {
            List { Text(verbatim: "Preview agent") }.navigationTitle(Text(verbatim: "Agents")).toolbar(removing: .sidebarToggle)
        } detail: {
            VStack(spacing: 12) {
                Text(verbatim: "The conversation stays here.").foregroundStyle(Theme.muted)
                if desktop == nil { Button { desktop = Self.make() } label: { Text(verbatim: "Open desktop") } }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .desktop($desktop)
            .navigationTitle(Text(verbatim: "Preview agent"))
            .navigationBarTitleDisplayMode(.inline)
        }
        .navigationSplitViewStyle(.balanced)
        .environment(\.desktopBeside, sizeClass == .regular ? { desktopOpen = $0 } : nil)
        .onAppear {
            // `-preview-landscape`: held sideways, for the simulator's screenshots.
            guard CommandLine.arguments.contains("-preview-landscape"),
                  let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight))
        }
    }
}
#endif
