import SwiftUI

/// "My connections": the member's own accounts, as the desktop's Manage connections lists them
/// (personal-account-manager.tsx). Any member can connect and disconnect them; each provider shows
/// its accounts with a Disconnect of their own, and GitHub and Linear can add another account.
struct PersonalConnectionsList: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors
    let teamId: String

    @State private var confirming: PersonalCredential?

    var body: some View {
        content
            .alert(
                confirmingTitle,
                isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                presenting: confirming
            ) { account in
                Button("Disconnect", role: .destructive) {
                    Task { await disconnect(account) }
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
            .task(id: teamId) { await connectors.loadPersonal(teamId: teamId) }
            .refreshable { await connectors.loadPersonal(teamId: teamId) }
    }

    @ViewBuilder
    private var content: some View {
        if let credentials = connectors.personal {
            List {
                Section {
                    ForEach(PersonalConnector.providers) { provider in
                        ProviderRow(
                            provider: provider,
                            accounts: PersonalConnector.accounts(credentials, provider: provider.key, teamId: teamId),
                            needsTeamClient: PersonalConnector.needsTeamGoogleClient(provider.key, client: connectors.googleClient),
                            connect: { Task { await connect(provider) } },
                            disconnect: { confirming = $0 }
                        )
                    }
                } footer: {
                    Text("Connect your own accounts so your Bots and tasks act as you.")
                }
                .listRowBackground(Theme.surface)
            }
            .scrollContentBackground(.hidden)
        } else if case .failed(let message) = connectors.personalPhase {
            ContentUnavailableView {
                Label("Couldn't load connectors", image: "lucide-wifi-off")
            } description: {
                Text(message)
            } actions: {
                Button("Try again") { Task { await connectors.loadPersonal(teamId: teamId) } }
                    .buttonStyle(.bordered)
            }
        } else {
            ProgressView().tint(Theme.muted)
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
            String(localized: "Your Bots and tasks will no longer have access. Google revokes the grant once neither Gmail nor Google Drive is connected.")
        case .neutral:
            String(localized: "\(account.login) is disconnected. Bots and tasks that used it lose access.")
        }
    }

    /// Signs in as onboarding and question cards do, then refreshes both this list and the
    /// credential options a Bot's picker reads, so the new account is offered there at once.
    private func connect(_ provider: PersonalConnector.Provider) async {
        guard await connectors.connectPersonal(provider: provider.key, teamId: teamId) else { return }
        await connectors.loadPersonal(teamId: teamId)
        await store.loadCredentialOptions(force: true)
    }

    private func disconnect(_ account: PersonalCredential) async {
        await connectors.disconnectPersonal(account, teamId: teamId)
        await store.loadCredentialOptions(force: true)
    }
}

private struct ProviderRow: View {
    @Environment(ConnectorsStore.self) private var connectors
    let provider: PersonalConnector.Provider
    let accounts: [PersonalCredential]
    let needsTeamClient: Bool
    let connect: () -> Void
    let disconnect: (PersonalCredential) -> Void

    private var busy: Bool { connectors.connecting != nil || connectors.disconnecting != nil }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            BrandLogo(name: provider.logo, size: 20)
                .foregroundStyle(Theme.heading)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(provider.title)
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.heading)
                    Spacer(minLength: 8)
                    if accounts.isEmpty {
                        connectButton("Connect")
                            .disabled(busy || needsTeamClient)
                    }
                }
                if accounts.isEmpty {
                    Text(provider.summary)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                    if needsTeamClient {
                        Text("Needs a Google OAuth client in Team settings.")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.warning)
                    }
                } else {
                    ForEach(accounts) { account in
                        AccountLine(account: account, busy: busy, reconnect: connect, disconnect: { disconnect(account) })
                    }
                    if PersonalConnector.multiAccount.contains(provider.key) {
                        connectButton("Connect another account")
                            .disabled(busy)
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
    }

    private func connectButton(_ title: LocalizedStringKey) -> some View {
        Button(action: connect) {
            if connectors.connecting == provider.key {
                ProgressView().controlSize(.small)
            } else {
                Text(title)
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
    }
}

/// One connected account: who it is, and Reconnect when the provider refused it.
private struct AccountLine: View {
    @Environment(ConnectorsStore.self) private var connectors
    let account: PersonalCredential
    let busy: Bool
    let reconnect: () -> Void
    let disconnect: () -> Void

    var body: some View {
        Group {
            if account.reconnectRequired {
                // Reconnect and Disconnect beside the account leave a narrow phone too little room, so they go under it.
                VStack(alignment: .leading, spacing: 6) {
                    summary
                    HStack(spacing: 8) {
                        Button("Reconnect", action: reconnect)
                            .accessibilityLabel(Text("Reconnect \(account.login)"))
                            .disabled(busy)
                        disconnectButton
                    }
                }
            } else {
                HStack(spacing: 8) {
                    summary
                    Spacer(minLength: 8)
                    disconnectButton
                }
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .lineLimit(1)
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 2) {
            Group {
                if account.reconnectRequired {
                    Text(account.login).foregroundStyle(Theme.heading)
                } else {
                    Text("Connected as \(account.login)").foregroundStyle(Theme.muted)
                }
            }
            .font(.system(size: 12.5))
            .truncationMode(.middle)
            if account.reconnectRequired || account.workspaceName != nil {
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundStyle(account.reconnectRequired ? Theme.warning : Theme.muted)
            }
        }
    }

    private var disconnectButton: some View {
        Button(action: disconnect) {
            if connectors.disconnecting == account.id {
                ProgressView().controlSize(.small)
            } else {
                Text("Disconnect")
            }
        }
        .accessibilityLabel(Text("Disconnect \(account.login)"))
        .disabled(busy)
    }

    private var detail: String {
        [account.workspaceName, account.reconnectRequired ? String(localized: "Reconnect required") : nil]
            .compactMap { $0 }
            .joined(separator: " · ")
    }
}
