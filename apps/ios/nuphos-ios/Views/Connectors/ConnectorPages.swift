import SwiftUI

/// What "N connected" opens: the member's own accounts, connected first and then the ones still
/// available, followed by what is shared with the team, on one page as the desktop's Manage
/// connections lists them.
struct ConnectionsPage: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors
    let teamId: String

    private var canConnect: Bool { store.selectedTeam?.isAdministrator == true }

    private var mine: [ConnectorCatalog.Row] {
        ConnectorCatalog.rows(personal: connectors.personal ?? [], inventory: nil, teamId: teamId)
            .filter { $0.source == .personal }
    }

    private var shared: [(category: Connector.Category, connectors: [Connector])] {
        connectors.inventory?.boundSections ?? []
    }

    var body: some View {
        let connected = ConnectorCatalog.reconnectFirst(mine.filter(\.isConnected))
        let available = mine.filter { !$0.isConnected }

        List {
            if !connected.isEmpty {
                Section {
                    ForEach(connected) { row(for: $0) }
                } header: {
                    heading("My connections", section: "Connected")
                }
                .listRowBackground(Theme.surface)
            }
            if !available.isEmpty {
                Section {
                    ForEach(available) { row(for: $0) }
                } header: {
                    heading(connected.isEmpty ? "My connections" : nil, section: "Available")
                } footer: {
                    Text("Connect your own accounts so your Bots and tasks act as you.")
                }
                .listRowBackground(Theme.surface)
            }

            if shared.isEmpty {
                Section {
                    Text("No connectors yet")
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.muted)
                } header: {
                    heading("Shared with the team", section: nil)
                } footer: {
                    adminNote
                }
                .listRowBackground(Theme.surface)
            } else {
                ForEach(Array(shared.enumerated()), id: \.element.category) { index, section in
                    Section {
                        ForEach(section.connectors) { connector in
                            ForEach(connectors.inventory?.bindings(for: connector) ?? []) { binding in
                                NavigationLink(value: ConnectorRoute.team(connector.key)) {
                                    BindingRow(connector: connector, binding: binding)
                                }
                            }
                        }
                    } header: {
                        heading(index == 0 ? "Shared with the team" : nil, section: LocalizedStringKey(section.category.title))
                    } footer: {
                        if index == shared.count - 1 { adminNote }
                    }
                    .listRowBackground(Theme.surface)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Connections")
        .refreshable { await connectors.loadCatalog(teamId: teamId, force: true) }
    }

    private func row(for row: ConnectorCatalog.Row) -> some View {
        NavigationLink(value: ConnectorRoute.personal(row.key)) {
            CatalogRowView(row: row, teamId: teamId)
        }
    }

    @ViewBuilder
    private var adminNote: some View {
        if !canConnect {
            Text("A team administrator can connect cloud accounts and integrations.")
        }
    }

    /// A block's large title, then its section's own.
    private func heading(_ title: LocalizedStringKey?, section: LocalizedStringKey?) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let title {
                Text(title)
                    .font(.title2.bold())
                    .foregroundStyle(Theme.heading)
            }
            if let section {
                Text(section)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.heading)
            }
        }
        .textCase(nil)
        .padding(.top, title == nil ? 4 : 16)
        .accessibilityAddTraits(.isHeader)
    }
}

/// One of the member's own services: each account it holds, with Reconnect when the provider
/// refused it and a Disconnect that asks first, then a way to add one.
struct PersonalConnectorPage: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors
    let key: String
    let teamId: String

    @State private var confirming: PersonalCredential?

    private var provider: PersonalConnector.Provider? { PersonalConnector.provider(key) }
    private var busy: Bool { connectors.connecting != nil || connectors.disconnecting != nil }
    /// Whether the sign-in for a new account, or `account`'s Reconnect, is running.
    private func signingIn(_ account: PersonalCredential? = nil) -> Bool {
        connectors.connecting == ConnectorsStore.personalKey(key, account: account?.id)
    }

    var body: some View {
        content
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle(provider?.title ?? key)
            .navigationBarTitleDisplayMode(.inline)
            .alert(
                confirmingTitle,
                isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                presenting: confirming
            ) { account in
                Button("Disconnect", role: .destructive) {
                    Task { await connectors.disconnect(account, teamId: teamId, refreshing: store) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { account in
                Text(Self.disconnectMessage(account))
            }
            .alert(
                connectors.disconnectError.map { String(localized: "Couldn't disconnect \($0.name)") } ?? "",
                isPresented: Binding(get: { connectors.disconnectError != nil }, set: { if !$0 { connectors.disconnectError = nil } })
            ) {
                Button("OK") { connectors.disconnectError = nil }
            } message: {
                Text(connectors.disconnectError?.message ?? "")
            }
            .refreshable { await connectors.loadPersonal(teamId: teamId) }
    }

    @ViewBuilder
    private var content: some View {
        if let provider, let credentials = connectors.personal {
            let accounts = PersonalConnector.accounts(credentials, provider: key, teamId: teamId)
            let needsTeamClient = PersonalConnector.needsTeamGoogleClient(key, client: connectors.googleClient)
            List {
                Section {
                    ServiceHeader(logo: provider.logo, title: provider.title, summary: String(localized: provider.summary))
                }
                .listRowBackground(Color.clear)

                ForEach(accounts) { account in
                    Section {
                        AccountSummary(account: account)
                        if account.reconnectRequired {
                            Button { signIn(provider, reconnecting: account) } label: {
                                busyLabel("Reconnect", running: signingIn(account))
                            }
                            .foregroundStyle(Theme.attention)
                            .accessibilityLabel(Text("Reconnect \(account.login)"))
                            .disabled(busy)
                        }
                        Button(role: .destructive) { confirming = account } label: {
                            busyLabel("Disconnect", running: connectors.disconnecting == account.id)
                        }
                        .foregroundStyle(.red)
                        .accessibilityLabel(Text("Disconnect \(account.login)"))
                        .disabled(busy)
                    }
                    .listRowBackground(Theme.surface)
                }

                if accounts.isEmpty || PersonalConnector.multiAccount.contains(key) {
                    Section {
                        Button { signIn(provider) } label: {
                            busyLabel(accounts.isEmpty ? "Connect" : "Connect another account", running: signingIn())
                        }
                        .disabled(busy || (accounts.isEmpty && needsTeamClient))
                    } footer: {
                        if accounts.isEmpty && needsTeamClient {
                            Text("Needs a Google OAuth client in Team settings.").foregroundStyle(Theme.warning)
                        } else {
                            Text("Connect your own accounts so your Bots and tasks act as you.")
                        }
                    }
                    .listRowBackground(Theme.surface)
                }
            }
        } else {
            ProgressView().tint(Theme.muted).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var confirmingTitle: String {
        guard let confirming else { return "" }
        let name = PersonalConnector.provider(confirming.provider)?.title ?? confirming.provider
        return String(localized: "Disconnect \(name)")
    }

    static func disconnectMessage(_ account: PersonalCredential) -> String {
        switch PersonalConnector.disconnectCopy(account.provider) {
        case .account:
            String(localized: "\(account.login) is disconnected and its grant is revoked at the provider. Your other accounts stay connected. Bots and tasks that used \(account.login) may need to pick another account.")
        case .google:
            String(localized: "Your Bots and tasks will no longer have access. Google revokes the grant when you disconnect the last Google service for this account in this team.")
        case .neutral:
            String(localized: "\(account.login) is disconnected. Bots and tasks that used it lose access.")
        }
    }

    private func signIn(_ provider: PersonalConnector.Provider, reconnecting account: PersonalCredential? = nil) {
        Task { await connectors.signIn(provider, teamId: teamId, reconnecting: account?.id, refreshing: store) }
    }
}

/// One of the team's connectors: what is bound to it, and Connect for an administrator.
struct TeamConnectorPage: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors
    let key: String
    let teamId: String

    @State private var formTarget: Connector?

    private var canConnect: Bool { store.selectedTeam?.isAdministrator == true }

    var body: some View {
        content
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle(Connector.named(key)?.title ?? key)
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $formTarget) { connector in
                ConnectorFormSheet(connector: connector, teamId: teamId) {}
            }
            .refreshable { await connectors.load(teamId: teamId, force: true) }
    }

    @ViewBuilder
    private var content: some View {
        if let connector = Connector.named(key) {
            let bindings = connectors.inventory?.bindings(for: connector) ?? []
            List {
                Section {
                    ServiceHeader(logo: connector.logo, title: connector.title, summary: String(localized: "Shared with the team"))
                }
                .listRowBackground(Color.clear)

                if !bindings.isEmpty {
                    Section {
                        ForEach(bindings) { BindingRow(connector: connector, binding: $0) }
                    }
                    .listRowBackground(Theme.surface)
                }

                if canConnect, connector.isConnectable {
                    Section {
                        Button {
                            connectors.start(connector, teamId: teamId) { formTarget = $0 }
                        } label: {
                            busyLabel(bindings.isEmpty ? "Connect" : "Connect another account", running: connectors.connecting == key)
                        }
                        .disabled(connectors.connecting != nil)
                    }
                    .listRowBackground(Theme.surface)
                } else if !canConnect {
                    Section {} footer: {
                        Text("A team administrator can connect cloud accounts and integrations.")
                    }
                }
            }
        }
    }
}

/// A service page's top: its mark, its name and what it does.
private struct ServiceHeader: View {
    let logo: String
    let title: String
    let summary: String

    var body: some View {
        HStack(spacing: 14) {
            ConnectorIcon(logo: logo, size: 56)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.heading)
                Text(summary)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted)
            }
        }
        .listRowInsets(EdgeInsets())
    }
}

/// One connected account: who it is, its workspace, and whether the provider refused it.
private struct AccountSummary: View {
    let account: PersonalCredential

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Group {
                if account.reconnectRequired {
                    Text(account.login)
                } else {
                    Text("Connected as \(account.login)")
                }
            }
            .font(.system(size: 15))
            .foregroundStyle(Theme.heading)
            .lineLimit(1)
            .truncationMode(.middle)
            if account.reconnectRequired || account.workspaceName != nil {
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundStyle(account.reconnectRequired ? Theme.warning : Theme.muted)
            }
        }
        .padding(.vertical, 2)
    }

    private var detail: String {
        [account.workspaceName, account.reconnectRequired ? String(localized: "Reconnect required") : nil]
            .compactMap { $0 }
            .joined(separator: " · ")
    }
}

/// A list button's title, or a spinner while its flow runs.
@ViewBuilder
private func busyLabel(_ title: LocalizedStringKey, running: Bool) -> some View {
    if running {
        ProgressView().controlSize(.small)
    } else {
        Text(title)
    }
}
