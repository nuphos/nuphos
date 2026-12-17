import SwiftUI

/// Where a Connectors row leads: the "N connected" page, or one service's own page.
enum ConnectorRoute: Hashable {
    case connections
    case personal(String)
    case team(String)
}

/// One service in the catalog and on the "N connected" page: its mark, its name, up to two lines
/// of description, and one capsule that says where it stands.
struct CatalogRowView: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors
    let row: ConnectorCatalog.Row
    let teamId: String
    /// A team connector's Connect: pushes its form, or leaves for the browser.
    var startTeam: (Connector) -> Void = { _ in }

    private var canConnect: Bool { store.selectedTeam?.isAdministrator == true }
    private var busy: Bool { connectors.connecting != nil || connectors.disconnecting != nil }
    private var busyKey: String { row.source == .personal ? ConnectorsStore.personalKey(row.key) : row.key }
    private var needsTeamClient: Bool {
        row.source == .personal && row.status == .connect
            && PersonalConnector.needsTeamGoogleClient(row.key, client: connectors.googleClient)
    }

    var body: some View {
        HStack(spacing: 12) {
            ConnectorIcon(logo: row.logo)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Theme.heading)
                if let subtitle {
                    Text(subtitle)
                        .font(.system(size: 13))
                        .foregroundStyle(needsTeamClient ? Theme.warning : Theme.muted)
                        .lineLimit(2)
                }
            }
            // The name and description take the room first; the capsule keeps its own width.
            .layoutPriority(1)
            Spacer(minLength: 8)
            capsule.fixedSize()
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("connector-row-\(row.id)")
    }

    /// A team connector not yet connected has none, so it does not repeat its section's title;
    /// a member is told who can connect it instead.
    private var subtitle: String? {
        if row.count > 1 { return String(localized: "\(row.count) accounts") }
        switch row.source {
        case .personal:
            if needsTeamClient { return String(localized: "Needs a Google OAuth client in Team settings.") }
            return PersonalConnector.provider(row.key).map { String(localized: $0.summary) }
        case .team:
            if row.count == 0 { return canConnect ? nil : String(localized: "A team administrator can connect cloud accounts and integrations.") }
            return Connector.named(row.key).flatMap { connectors.inventory?.bindings(for: $0).first?.label }
        }
    }

    @ViewBuilder
    private var capsule: some View {
        if connectors.connecting == busyKey {
            ProgressView().controlSize(.small).tint(Theme.muted)
        } else {
            switch row.status {
            case .connected:
                // Not a button: the row is the way in, to the accounts behind it.
                Text("Connected")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.muted)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 30)
                    .background(Theme.control, in: Capsule())
            case .reconnect:
                InboxOption(title: String(localized: "Reconnect"), primary: true, height: 30, size: 13, tint: Theme.attention) {
                    signIn()
                }
                .disabled(busy)
                .accessibilityIdentifier("connector-reconnect-\(row.id)")
            case .connect:
                if row.source == .personal || (canConnect && Connector.named(row.key)?.isConnectable == true) {
                    InboxOption(title: String(localized: "Connect"), primary: true, height: 30, size: 13) {
                        if row.source == .personal { signIn() } else if let connector = Connector.named(row.key) { startTeam(connector) }
                    }
                    .disabled(busy || needsTeamClient)
                    .accessibilityIdentifier("connector-connect-\(row.id)")
                }
            }
        }
    }

    private func signIn() {
        guard let provider = PersonalConnector.provider(row.key) else { return }
        Task { await connectors.signIn(provider, teamId: teamId, refreshing: store) }
    }
}

/// A service's mark on a rounded tile, as large as the catalog's rows want it.
struct ConnectorIcon: View {
    let logo: String
    var size: CGFloat = 40

    var body: some View {
        BrandLogo(name: logo, size: size * 0.55)
            .foregroundStyle(Theme.heading)
            .frame(width: size, height: size)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: size * 0.25, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: size * 0.25, style: .continuous).stroke(Theme.hairline))
            .accessibilityHidden(true)
    }
}

/// One thing bound to a team connector: its label and where it points.
struct BindingRow: View {
    let connector: Connector
    let binding: ConnectorBinding

    var body: some View {
        HStack(spacing: 12) {
            BrandLogo(name: connector.logo, size: 20)
                .foregroundStyle(Theme.heading)
            VStack(alignment: .leading, spacing: 2) {
                Text(binding.label)
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.heading)
                Text(binding.detail ?? connector.title)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
    }
}

extension ConnectorsStore {
    /// Both halves of the catalog: what the team has bound, and the member's own accounts.
    func loadCatalog(teamId: String, force: Bool) async {
        async let inventory: Void = load(teamId: teamId, force: force)
        async let personal: Void = loadPersonal(teamId: teamId)
        _ = await (inventory, personal)
    }

    /// Signs in as onboarding and question cards do, then refreshes both the accounts and the
    /// credential options a Bot's picker reads, so the new account is offered there at once.
    func signIn(_ provider: PersonalConnector.Provider, teamId: String, reconnecting account: String? = nil,
                refreshing store: AgentStore) async {
        guard await connectPersonal(provider: provider.key, teamId: teamId, reconnecting: account) else { return }
        await loadPersonal(teamId: teamId)
        await store.loadCredentialOptions(force: true)
    }

    func disconnect(_ account: PersonalCredential, teamId: String, refreshing store: AgentStore) async {
        await disconnectPersonal(account, teamId: teamId)
        await store.loadCredentialOptions(force: true)
    }

    /// A team connector's Connect: a credential form is pushed through `showForm`; OAuth and the
    /// GitHub App leave for the browser from here.
    func start(_ connector: Connector, teamId: String, showForm: (Connector) -> Void) {
        if case .form = connector.bind {
            showForm(connector)
            return
        }
        Task { await connect(connector, teamId: teamId) }
    }
}
