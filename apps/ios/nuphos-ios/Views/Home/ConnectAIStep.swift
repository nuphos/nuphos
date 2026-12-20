#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import SwiftUI

/// The onboarding step after the cloud computer is claimed (#7651): connect an AI subscription. It is a page
/// pushed onto the tour's navigation, so Back returns to the claim page and Connect later goes on to naming the
/// Bot. The sign-in runs on the new Box, through the same runtime sign-in as the Runtimes page
/// (`NewRuntimeSheet`, `AgentSetupView`), so nothing here is new on the backend.
struct ConnectAIStep: View {
    @Environment(AuthSession.self) private var auth
    @Environment(\.openURL) private var openURL
    let team: Team
    /// The Box the sign-in runs on.
    let deviceId: String
    /// The person continued with this signed-in runtime, which the first Bot then uses.
    let onContinue: (RuntimeInstance) -> Void
    /// The person puts connecting off: the first Bot is created on the computer's own runtime.
    let onSkip: () -> Void

    @State private var store: AgentStore?
    @State private var loadFailed = false
    /// The sheet of provider sign-up links.
    @State private var showingSignUp = false
    @State private var signingIn: RuntimeInstance.Provider?
    /// The runtime signed in last, or found signed in already.
    @State private var connected: RuntimeInstance?

    /// Why a runtime cannot be added now: it configures the computer, which must run and be the person's to manage.
    private var blockedReason: LocalizedStringKey? {
        guard let device, !device.canAddRuntime else { return nil }
        return device.canManage
            ? "Your computer is not running yet. Try again in a moment."
            : "You can use this computer but not change it. Ask its owner to connect an AI subscription."
    }

    private var device: AgentDevice? { store?.agentDevices.first { $0.deviceId == deviceId } }
    /// What the rows mark as connected: the computer's signed-in runtimes, and the one just signed in even when
    /// the reloaded list still reads stale.
    private var connectedProviders: Set<RuntimeInstance.Provider> {
        OnboardingAI.connectedProviders(store?.runtimes ?? [], deviceId: deviceId)
            .union(connected.map { [$0.provider] } ?? [])
    }
    private var existing: [RuntimeInstance] { store?.runtimes.filter { $0.local?.deviceId == deviceId } ?? [] }

    var body: some View {
        Group {
            if store?.runtimesLoaded == true, device != nil {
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
        .tint(Theme.heading)
        .task { await load() }
        // Every provider signs in in this one sheet; closing it returns to the list, with nothing said. A sign-in
        // that fails shows its reason inside the sheet, where it can be retried.
        .sheet(isPresented: $showingSignUp) { SignUpSheet() }
        .sheet(item: $signingIn) { provider in
            if let store, let device {
                SignInModal(provider: provider, team: team, device: device, existing: existing,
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
                // The tour's own header, with the same top room as the other onboarding pages.
                TourHeader(title: "Connect an AI subscription",
                           detail: "Your Bots think with your own AI subscription. Connect one to get started. You sign in on the computer you just claimed.")
                    .frame(maxWidth: .infinity)
                    .padding(.top, 12)

                VStack(spacing: 0) {
                    ForEach(Array(OnboardingAI.providers.enumerated()), id: \.element.rawValue) { index, provider in
                        if index > 0 { Divider().padding(.leading, 62) }
                        Button { choose(provider) } label: { row(provider) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("connect-ai.\(provider.rawValue)")
                    }
                }
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))

            }
            .frame(maxWidth: 480)
            .padding(.horizontal, 24).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        // One button under the list, which says what the page can do now: put connecting off, or go on with what is connected.
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 4) {
                bottomButton
                Button { showingSignUp = true } label: {
                    Text("I don’t have a subscription yet").font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("connect-ai.none")
            }
            .frame(maxWidth: 480)
            .padding(.horizontal, 24).padding(.bottom, 8)
            .frame(maxWidth: .infinity)
            .background(Theme.canvas)
        }
    }

    @ViewBuilder private var bottomButton: some View {
        switch OnboardingAI.bottomAction(connectedCount: connectedProviders.count) {
        case .connectLater:
            Button { onSkip() } label: {
                Text("Connect later").font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.button))
                    .overlay(RoundedRectangle(cornerRadius: Theme.Radius.button).strokeBorder(Theme.muted.opacity(0.2)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connect-ai.later")
        case .continue:
            Button { if let connected { onContinue(connected) } } label: { Text("Continue").frame(maxWidth: .infinity) }
                .buttonStyle(DesignPrimaryButtonStyle())
                .accessibilityIdentifier("connect-ai.continue")
        }
    }

    /// Puts connecting off where there is no list: the first Bot runs on the computer's own runtime until an account is connected.
    private var connectLater: some View {
        Button { onSkip() } label: {
            Text("Connect later")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .accessibilityIdentifier("connect-ai.later")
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
            // As Desktop's connect rows: a clear state, and the action only for what is not connected yet.
            if connectedProviders.contains(provider) {
                Label { Text("Connected").font(.footnote.weight(.medium)) } icon: { LucideIcon("circle-check") }
                    .foregroundStyle(.green)
                    .accessibilityIdentifier("connect-ai.\(provider.rawValue).connected")
            } else {
                Text("Connect").font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.heading)
                    .padding(.horizontal, 14).frame(minHeight: 30)
                    .background(Theme.sunken, in: Capsule())
            }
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
        case .codebuddy: "CodeBuddy account"
        default: "A model provider, such as Nous Portal or OpenRouter"
        }
    }

    private func blocked(_ reason: LocalizedStringKey) -> some View {
        VStack(spacing: 12) {
            Text(reason).foregroundStyle(Theme.body).multilineTextAlignment(.center)
                .accessibilityIdentifier("connect-ai.blocked")
            Button("Try again") { Task { await load() } }.prominentButton()
            connectLater
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var failed: some View {
        VStack(spacing: 12) {
            Text(loadFailure).foregroundStyle(Theme.body).multilineTextAlignment(.center)
                .accessibilityIdentifier("connect-ai.load-failed")
            Button("Try again") { Task { await load() } }.prominentButton()
            connectLater
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// What did not load, so a retry is not a blind one.
    private var loadFailure: LocalizedStringKey {
        if store?.runtimesLoaded != true { return "Could not load your AI connections. Check your connection and try again." }
        return "Your computer is not listed yet. Try again in a moment."
    }

    // MARK: Actions

    /// The sign-in's Done is trusted: it only appears once the login succeeded. The reload only refreshes the
    /// list, so a reload that fails or still reads stale never turns a finished sign-in into a failure.
    private func accept(_ runtime: RuntimeInstance) async {
        await store?.loadRuntimes()
        connected = OnboardingAI.connectedAfterDone(runtime, reloaded: store?.runtimes ?? [])
    }

    private func choose(_ provider: RuntimeInstance.Provider) {
        // One already signed in is used, not doubled.
        if let done = existing.first(where: { $0.provider == provider && $0.local?.signedIn == true && $0.status == .active }) {
            connected = done   // The first Bot uses this one; Continue is under the list.
            return
        }
        signingIn = provider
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

// MARK: - Sign up

/// Where to get a subscription, for someone who has none: a sheet over the list, one row for each provider that
/// opens its own plans page. Closing it returns to the list, where the person signs in or connects later.
private struct SignUpSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    /// The provider's own page for signing up or choosing a plan.
    static func signUp(_ provider: RuntimeInstance.Provider) -> URL? {
        switch provider {
        case .claudeCode: URL(string: "https://claude.com/pricing")
        case .codex: URL(string: "https://chatgpt.com/pricing")
        case .grok: URL(string: "https://grok.com/plans")
        default: nil
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Nuphos does not include AI usage. Your Bots use a subscription of your own. Sign up with a provider, then come back here to connect it.")
                        .font(.subheadline).foregroundStyle(Theme.body)
                    VStack(spacing: 0) {
                        let options = OnboardingAI.providers.filter { Self.signUp($0) != nil }
                        ForEach(Array(options.enumerated()), id: \.element.rawValue) { index, provider in
                            if index > 0 { Divider().padding(.leading, 62) }
                            Button { if let url = Self.signUp(provider) { openURL(url) } } label: { plan(provider) }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("connect-ai.signup.\(provider.rawValue)")
                        }
                    }
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                }
                .padding(24)
            }
            .background(Theme.canvas)
            .foregroundStyle(Theme.heading)
            .navigationTitle("Get a subscription")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button { dismiss() } label: { LucideIcon("x") }.accessibilityLabel("Close") } }
        }
        .presentationDetents([.medium])
        .accessibilityIdentifier("connect-ai.explainer")
    }

    private func plan(_ provider: RuntimeInstance.Provider) -> some View {
        HStack(spacing: 12) {
            ProviderIcon(provider: provider, size: 38)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: RuntimeInstance.Provider.name(provider.rawValue)).font(.body.weight(.medium))
                Text(ConnectAIStep.plans(provider)).font(.footnote).foregroundStyle(Theme.body)
            }
            Spacer(minLength: 0)
            LucideIcon("arrow-up-right").foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}

// MARK: - Sign-in sheet

/// One sheet for every provider, so they open and close alike. Codex first explains the device code setting,
/// then goes on to the same sign-in as the others, inside the sheet.
private struct SignInModal: View {
    @Environment(\.dismiss) private var dismiss
    let provider: RuntimeInstance.Provider
    let team: Team
    let device: AgentDevice
    let existing: [RuntimeInstance]
    let onConnected: (RuntimeInstance) -> Void
    @State private var guideDone = false

    var body: some View {
        if OnboardingAI.needsDeviceCodeGuide(provider) && !guideDone {
            NavigationStack {
                ChatGPTDeviceCodeGuide { guideDone = true }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button { dismiss() } label: { LucideIcon("x") }.accessibilityLabel("Close") } }
            }
        } else {
            NewRuntimeSheet(team: team, device: device, existing: existing, preselected: provider, iconClose: true, onConnected: onConnected)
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
                    step(2, "In Settings, open Security and turn on the device code login switch (its name mentions Codex).")
                    step(3, "Come back here. You copy a code and approve it in ChatGPT.")
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))

                VStack(alignment: .leading, spacing: 10) {
                    Label("Team or Enterprise account? A workspace administrator has to turn this on first. If you can’t find the option, send them this note.",
                          image: "lucide-triangle-alert")
                        .font(.footnote).foregroundStyle(Theme.attention)
                    Button {
                        UIPasteboard.general.string = String(localized: "Please turn on device code login for Codex in our ChatGPT workspace settings (Settings, then Security), so I can connect my account to Nuphos.")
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
