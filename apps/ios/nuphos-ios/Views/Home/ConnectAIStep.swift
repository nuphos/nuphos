#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import SwiftUI

/// The onboarding step after the cloud computer is claimed (#7651): connect an AI subscription. There is
/// no skip, only a way back. The sign-in runs on the new Box, through the same runtime sign-in as the
/// Runtimes page (`NewRuntimeSheet`, `AgentSetupView`), so nothing here is new on the backend.
struct ConnectAIStep: View {
    @Environment(AuthSession.self) private var auth
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let team: Team
    /// The Box the sign-in runs on.
    let deviceId: String
    /// The person continued with this signed-in runtime, which the first Bot then uses.
    let onContinue: (RuntimeInstance) -> Void

    private enum Route: Hashable { case noSubscription, chatGPTGuide }

    @State private var store: AgentStore?
    @State private var loadFailed = false
    @State private var route: Route?
    @State private var signingIn: RuntimeInstance.Provider?
    /// The runtime signed in last, or found signed in already.
    @State private var connected: RuntimeInstance?
    /// A sign-in that closed without the runtime being signed in.
    @State private var unfinished = false

    /// Why a runtime cannot be added now: it configures the computer, which must run and be the person's to manage.
    private var blockedReason: LocalizedStringKey? {
        guard let device, !device.canAddRuntime else { return nil }
        return device.canManage
            ? "Your computer is not running yet. Try again in a moment."
            : "You can use this computer but not change it. Ask its owner to connect an AI subscription."
    }

    private var device: AgentDevice? { store?.agentDevices.first { $0.deviceId == deviceId } }
    private var existing: [RuntimeInstance] { store?.runtimes.filter { $0.local?.deviceId == deviceId } ?? [] }

    var body: some View {
        NavigationStack {
            Group {
                if let connected {
                    connectedPage(connected)
                } else if store?.runtimesLoaded == true, device != nil {
                    if let reason = blockedReason { blocked(reason) } else { list }
                } else if loadFailed {
                    failed
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(Theme.canvas)
            .foregroundStyle(Theme.heading)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { LucideIcon("chevron-left") }
                        .accessibilityLabel("Back")
                        .accessibilityIdentifier("connect-ai.back")
                }
            }
            .navigationDestination(item: $route) { destination in
                switch destination {
                case .noSubscription: NoSubscriptionPage()
                case .chatGPTGuide: ChatGPTDeviceCodeGuide { route = nil; signingIn = .codex }
                }
            }
        }
        .tint(Theme.heading)
        .task { await load() }
        .sheet(item: $signingIn) { provider in
            if let store, let device {
                NewRuntimeSheet(team: team, device: device, existing: existing, preselected: provider,
                                onConnected: { runtime in Task { await accept(runtime) } })
                    .environment(store)
                    .environment(auth)
            }
        }
    }

    // MARK: Pages

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(spacing: 8) {
                    Text("Connect an AI subscription").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                    Text("Your Bots think with your own AI subscription. Connect one to get started. You sign in on the computer you just claimed.")
                        .font(.subheadline).foregroundStyle(Theme.body)
                }
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)

                if unfinished {
                    Text("Sign-in did not finish. Choose a subscription to try again.")
                        .font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("connect-ai.unfinished")
                }

                VStack(spacing: 0) {
                    ForEach(Array(OnboardingAI.providers.enumerated()), id: \.element.rawValue) { index, provider in
                        if index > 0 { Divider().padding(.leading, 62) }
                        Button { choose(provider) } label: { row(provider) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("connect-ai.\(provider.rawValue)")
                    }
                }
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))

                Button { route = .noSubscription } label: {
                    Text("I don’t have a subscription yet")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("connect-ai.none")
            }
            .frame(maxWidth: 480)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
    }

    private func row(_ provider: RuntimeInstance.Provider) -> some View {
        HStack(spacing: 12) {
            ProviderIcon(provider: provider, size: 38)
            VStack(alignment: .leading, spacing: 2) {
                Text(NewRuntime.previews.contains(provider)
                     ? String(localized: "\(RuntimeInstance.Provider.name(provider.rawValue)) · Preview")
                     : RuntimeInstance.Provider.name(provider.rawValue)).font(.body.weight(.medium))
                Text(Self.plans(provider)).font(.footnote).foregroundStyle(Theme.body)
            }
            Spacer(minLength: 0)
            LucideIcon("chevron-right").foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .contentShape(Rectangle())
    }

    /// Which accounts work with each provider, as the runtimes documentation lists them.
    static func plans(_ provider: RuntimeInstance.Provider) -> LocalizedStringKey {
        switch provider {
        case .claudeCode: "Paid personal, Team or Enterprise plan"
        case .codex: "A ChatGPT plan that includes Codex"
        case .grok: "xAI account"
        case .antigravity: "Personal Google account, Gemini API key or Google Cloud"
        case .opencode: "Free models without signing in, or a model provider"
        case .dsh: "DeepSeek account, DeepSeek API key or OpenCode Go key"
        case .pi: "A model provider’s API key or sign-in"
        case .cursor: "Cursor account"
        case .codebuddy: "CodeBuddy account"
        case .minimax: "MiniMax global account"
        default: "A model provider, such as Nous Portal or OpenRouter"
        }
    }

    private func connectedPage(_ runtime: RuntimeInstance) -> some View {
        VStack(spacing: 16) {
            Spacer(minLength: 24)
            ProviderIcon(provider: runtime.provider, size: 72)
                .overlay(alignment: .bottomTrailing) {
                    LucideIcon("circle-check")
                        .font(.system(size: 26))
                        .foregroundStyle(.white, .green)
                        .background(Circle().fill(Theme.canvas).padding(-2))
                        .offset(x: 8, y: 8)
                }
            Text("\(runtime.providerName) is connected").font(.title2.bold()).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text("Your computer now has an AI brain. Your first Bot will use it.")
                .font(.subheadline).foregroundStyle(Theme.body).multilineTextAlignment(.center)
            Spacer()
            VStack(spacing: 4) {
                Button { onContinue(runtime) } label: { Text("Continue").frame(maxWidth: .infinity) }
                    .buttonStyle(DesignPrimaryButtonStyle())
                    .accessibilityIdentifier("connect-ai.continue")
                Button { connected = nil } label: {
                    Text("Connect another").font(.subheadline.weight(.medium)).foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity)
    }

    private func blocked(_ reason: LocalizedStringKey) -> some View {
        VStack(spacing: 12) {
            Text(reason).foregroundStyle(Theme.body).multilineTextAlignment(.center)
                .accessibilityIdentifier("connect-ai.blocked")
            Button("Try again") { Task { await load() } }.prominentButton()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var failed: some View {
        VStack(spacing: 12) {
            Text("Could not load your computer.").foregroundStyle(Theme.body)
            Button("Try again") { Task { await load() } }.prominentButton()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: Actions

    /// The sign-in closed: the runtime counts only when the account lists it signed in. A reload that
    /// fails keeps what the sign-in reported, so a finished sign-in is never lost.
    private func accept(_ runtime: RuntimeInstance) async {
        await store?.loadRuntimes()
        let fresh = store?.runtimes.first { $0.id == runtime.id }
        if let fresh, fresh.local?.signedIn != true { unfinished = true; return }
        unfinished = false
        connected = fresh ?? runtime
    }

    private func choose(_ provider: RuntimeInstance.Provider) {
        // One already signed in is used, not doubled. OpenCode ships signed in on free credit, so it can still add its own.
        if provider != .opencode,
           let done = existing.first(where: { $0.provider == provider && $0.local?.signedIn == true && $0.status == .active }) {
            connected = done
            return
        }
        if OnboardingAI.needsDeviceCodeGuide(provider) { route = .chatGPTGuide } else { signingIn = provider }
    }

    private func load() async {
        guard let token = auth.token else { return }
        loadFailed = false
        let accountStore = store ?? AgentStore(token: token, loadsHistory: false)
        if store == nil {
            await accountStore.loadTeams()
            accountStore.select(team: team)
            store = accountStore
        }
        async let runtimes: Void = accountStore.loadRuntimes()
        async let devices: Void = accountStore.loadAgentDevices(metrics: false)
        _ = await (runtimes, devices)
        guard !Task.isCancelled else { return }
        if !accountStore.runtimesLoaded || accountStore.agentDevices.first(where: { $0.deviceId == deviceId }) == nil {
            loadFailed = true
            return
        }
        // Back here after leaving halfway: an account that signed in already is shown as connected.
        if connected == nil, let done = OnboardingAI.connected(accountStore.runtimes, deviceId: deviceId) {
            connected = done
        }
    }
}

extension RuntimeInstance.Provider: Identifiable {
    var id: String { rawValue }
}

// MARK: - No subscription

/// Which subscriptions work, for someone who has none. It only goes back: the step cannot be skipped.
private struct NoSubscriptionPage: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text("You need an AI subscription").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                Text("Nuphos does not include AI usage. Your Bots use a subscription of your own, so connect one to continue. Sign up with the provider, then come back here.")
                    .font(.subheadline).foregroundStyle(Theme.body)
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(OnboardingAI.providers.filter { !NewRuntime.previews.contains($0) }, id: \.rawValue) { provider in
                        plan(RuntimeInstance.Provider.name(provider.rawValue), ConnectAIStep.plans(provider))
                    }
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                Text("Once you have one, go back and connect it. Your progress is kept.")
                    .font(.footnote).foregroundStyle(Theme.muted)
            }
            .frame(maxWidth: 480)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(Theme.canvas)
        .foregroundStyle(Theme.heading)
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("connect-ai.explainer")
    }

    private func plan(_ name: String, _ plans: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: name).font(.body.weight(.medium))
            Text(plans).font(.footnote).foregroundStyle(Theme.body)
        }
    }
}

// MARK: - ChatGPT device code

/// Three steps for someone new to ChatGPT's device code sign-in, which an account has to switch on first,
/// and the note a Team or Enterprise member passes to their administrator.
private struct ChatGPTDeviceCodeGuide: View {
    @Environment(\.openURL) private var openURL
    let enabled: () -> Void
    @State private var copied = false

    private static let settings = URL(string: "https://chatgpt.com/#settings/Security")!

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Turn on device code sign-in in ChatGPT first").font(.title2.bold())
                        .accessibilityAddTraits(.isHeader)
                    Text("A one-time setting, about a minute.").font(.subheadline).foregroundStyle(Theme.body)
                }
                VStack(alignment: .leading, spacing: 16) {
                    step(1, "Open ChatGPT on the web, tap your profile picture, then Settings.")
                    step(2, "Open Security and turn on device code authorization.")
                    step(3, "Come back here. You copy a code and approve it in ChatGPT.")
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))

                VStack(alignment: .leading, spacing: 10) {
                    Label("Team or Enterprise account? A workspace administrator has to turn this on first. If you can’t find the option, send them this note.",
                          image: "lucide-triangle-alert")
                        .font(.footnote).foregroundStyle(Theme.attention)
                    Button {
                        UIPasteboard.general.string = String(localized: "Please turn on device code authorization in our ChatGPT workspace settings (Settings, then Security), so I can connect my account to Nuphos.")
                        copied = true
                    } label: {
                        Text(copied ? "Copied" : "Copy note for your administrator").font(.footnote.weight(.medium))
                    }
                }

                VStack(spacing: 4) {
                    Button { openURL(Self.settings) } label: { Text("Open ChatGPT settings").frame(maxWidth: .infinity) }
                        .buttonStyle(DesignPrimaryButtonStyle())
                    Button(action: enabled) {
                        Text("I’ve turned it on").font(.subheadline.weight(.medium)).foregroundStyle(Theme.heading)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .accessibilityIdentifier("connect-ai.codex.enabled")
                }
            }
            .frame(maxWidth: 480)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(Theme.canvas)
        .foregroundStyle(Theme.heading)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(verbatim: "\(number)").font(.footnote.weight(.bold))
                .frame(width: 24, height: 24)
                .background(Theme.heading.opacity(0.1), in: Circle())
            Text(text).font(.subheadline)
        }
    }
}
#endif
