#if os(iOS)
import SwiftUI

/// An explicit onboarding action. Each picked tool, from `OnboardingConnectors.tools`, gets a
/// Connect button: a team connector runs the same sign-in as Connectors, and Gmail, Google Drive
/// and Google Calendar sign in to the member's own Google account as the desktop's Connectors page
/// does. The credential is then added to the Bot's own session, and the button becomes Try, which
/// sends the tool's read-only first task. A tool the Bot can already use starts at Try.
struct OnboardingConnectorActions: View {
    /// One button: a table entry, with its team connector when it is one.
    struct Item: Identifiable, Equatable {
        let tool: OnboardingConnectors.Tool
        let connector: Connector?
        var key: String { tool.key }
        var title: String { tool.title }
        var id: String { key }

        init?(key: String) {
            guard let tool = OnboardingConnectors.tool(key) else { return nil }
            self.tool = tool
            switch tool.kind {
            case .personal:
                connector = nil
            case .team:
                guard let connector = Connector.named(key) else { return nil }
                self.connector = connector
            }
        }

        static func == (lhs: Item, rhs: Item) -> Bool { lhs.key == rhs.key }
    }

    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors
    @Environment(\.locale) private var locale
    let target: PushTarget
    let channel: ChannelSession

    @State private var active: Item?
    @State private var choices: [CredentialCatalog.Item] = []
    @State private var choosing = false
    @State private var choosingConnector: Item?
    @State private var connected: Set<String> = []
    @State private var tried: Set<String> = []
    @State private var failure: String?

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(target.onboardingConnectorKeys.compactMap(Item.init(key:))) { connector in
                    if connected.contains(connector.key) {
                        if !tried.contains(connector.key) {
                            Button { tryConnector(connector) } label: {
                                Text("Try \(connector.title)")
                            }
                        }
                    } else {
                        Button { Task { await connect(connector) } } label: {
                            if active == connector {
                                ProgressView()
                            } else {
                                Text("Connect \(connector.title)")
                            }
                        }
                        .disabled(active != nil || choosing)
                    }
                }
            }
            .buttonStyle(.bordered)
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
        }
        .scrollIndicators(.hidden)
        .task(id: target.onboardingBotId) { await markConnected() }
        .background(Theme.chatCanvas)
        .confirmationDialog("Choose credentials", isPresented: $choosing, titleVisibility: .visible) {
            ForEach(choices) { item in
                Button(item.label) {
                    guard let connector = choosingConnector, active == nil else { return }
                    active = connector
                    Task { await grant(item, for: connector) }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Couldn't connect", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK") { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }

    private func available(for connector: Item) async -> [CredentialCatalog.Item] {
        await store.loadCredentialOptions(force: true)
        return loaded(for: connector)
    }

    /// The selectable credentials for `connector` in the options already loaded.
    private func loaded(for connector: Item) -> [CredentialCatalog.Item] {
        let selectionKey = connector.connector == nil ? "personalCredentialIds" : CredentialCatalog.connectKeys[connector.key]
        return store.credentialCatalog?.answering([connector.key]).allItems.filter {
            $0.selectable && $0.provider.selectionKey == selectionKey
        } ?? []
    }

    /// Runs the sign-in that adds `connector`: the team's connect flow, or the member's own account.
    private func signIn(_ connector: Item) async -> Bool {
        if let team = connector.connector {
            return await connectors.connect(team, teamId: target.teamId)
        }
        return await connectors.connectPersonal(provider: connector.key, teamId: target.teamId)
    }

    private func connect(_ connector: Item) async {
        guard active == nil else { return }
        active = connector
        var items = await available(for: connector)
        if items.isEmpty {
            if let error = store.credentialCatalogError {
                failure = error
                active = nil
                return
            }
            guard await signIn(connector) else {
                failure = connectors.connectError
                connectors.connectError = nil
                active = nil
                return
            }
            items = await available(for: connector)
        }
        switch items.count {
        case 0:
            failure = store.credentialCatalogError ?? String(localized: "Couldn't load your credentials. Try again.")
            active = nil
        case 1:
            await grant(items[0], for: connector)
        default:
            choices = items
            choosingConnector = connector
            active = nil
            choosing = true
        }
    }

    private func grant(_ item: CredentialCatalog.Item, for connector: Item) async {
        defer { active = nil }
        guard let botId = target.onboardingBotId else { return }
        do {
            let detail = try await NuphosAPI.conversationDetail(token: store.token, teamId: target.teamId, sessionId: botId, tail: 1)
            var selection = CredentialSelection(json: detail.credentialAccess ?? .object([:]))
            if !selection.contains(item) {
                selection.toggle(item)
                try await AgentChatAPI.updateCredentials(token: store.token, teamId: target.teamId, sessionId: botId, selection: selection)
            }
            connected.insert(connector.key)
        } catch {
            failure = error.localizedDescription
        }
    }

    /// Starts at Try for every tool the Bot can already use, so nothing asks to connect twice.
    private func markConnected() async {
        guard let botId = target.onboardingBotId else { return }
        let items = target.onboardingConnectorKeys.compactMap(Item.init(key:))
        guard !items.isEmpty,
              let detail = try? await NuphosAPI.conversationDetail(token: store.token, teamId: target.teamId, sessionId: botId, tail: 1)
        else { return }
        let selection = CredentialSelection(json: detail.credentialAccess ?? .object([:]))
        await store.loadCredentialOptions(force: true)
        for item in items where loaded(for: item).contains(where: selection.contains) {
            connected.insert(item.key)
        }
    }

    private func tryConnector(_ connector: Item) {
        // The onboarding language's own strings, as the tour's demo reply reads them.
        let bundle = Bundle.main.path(forResource: locale.identifier, ofType: "lproj").flatMap(Bundle.init(path:)) ?? .main
        let prompt = String(localized: String.LocalizationValue(connector.tool.tryPrompt.key), bundle: bundle)
        tried.insert(connector.key)
        channel.send(ComposerSubmission(text: prompt, attachments: []))
    }
}
#endif
