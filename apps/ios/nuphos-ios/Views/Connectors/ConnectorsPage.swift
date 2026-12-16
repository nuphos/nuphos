import SwiftUI

/// Connectors, as #6415 lays them out: one catalog of the member's own accounts and the team's
/// connectors, filtered by category chips and search, each row with a capsule that says where it
/// stands. "N connected" opens what is connected; a row opens the service's own page, where its
/// accounts are managed. Administrators connect team connectors from here; everyone else reads
/// who can on the team rows they cannot connect.
struct ConnectorsPage: View {
    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors

    @State private var search = ""
    @State private var category: Connector.Category?
    @State private var formTarget: Connector?

    private var team: Team? { store.selectedTeam }
    private var teamId: String { team?.id ?? "" }

    private var rows: [ConnectorCatalog.Row] {
        ConnectorCatalog.rows(personal: connectors.personal ?? [], inventory: connectors.inventory, teamId: teamId)
    }

    var body: some View {
        @Bindable var connectors = connectors

        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .searchable(text: $search, prompt: "Search connectors")
            .toolbar {
                if isLoaded {
                    ToolbarItem(placement: .primaryAction) {
                        NavigationLink(value: ConnectorRoute.connections) {
                            Text("\(ConnectorCatalog.connectedCount(rows)) connected")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.heading)
                                .lineLimit(1)
                        }
                        .accessibilityIdentifier("connectors-connected")
                    }
                }
            }
            .navigationDestination(for: ConnectorRoute.self) { route in
                switch route {
                case .connections: ConnectionsPage(teamId: teamId)
                case .personal(let key): PersonalConnectorPage(key: key, teamId: teamId)
                case .team(let key): TeamConnectorPage(key: key, teamId: teamId)
                }
            }
            .navigationDestination(item: $formTarget) { connector in
                ConnectorFormSheet(connector: connector, teamId: teamId) {}
            }
            .alert(
                "Couldn't connect",
                isPresented: Binding(get: { connectors.connectError != nil }, set: { if !$0 { connectors.connectError = nil } })
            ) {
                Button("OK") { connectors.connectError = nil }
            } message: {
                Text(connectors.connectError ?? "")
            }
            // As the page appears and when the team changes, re-read only if the
            // last reading is older than `ConnectorsStore.freshFor`.
            .task(id: team?.id) { await load(force: false) }
    }

    private func load(force: Bool) async {
        guard let id = team?.id else { return }
        await connectors.loadCatalog(teamId: id, force: force)
    }

    private var isLoaded: Bool { connectors.inventory != nil && connectors.personal != nil }

    private var failure: String? {
        if connectors.inventory == nil, case .failed(let message) = connectors.phase { return message }
        if connectors.personal == nil, case .failed(let message) = connectors.personalPhase { return message }
        return nil
    }

    /// A reload failure with a list already on screen keeps the list: the
    /// rows are still true.
    @ViewBuilder
    private var content: some View {
        if isLoaded {
            catalog
        } else if let failure {
            ContentUnavailableView {
                Label("Couldn't load connectors", image: "lucide-wifi-off")
            } description: {
                Text(failure)
            } actions: {
                Button("Try again") { Task { await load(force: true) } }
                    .buttonStyle(.bordered)
            }
        } else {
            ProgressView().tint(Theme.muted)
        }
    }

    private var catalog: some View {
        let sections = ConnectorCatalog.sections(rows, category: category, search: search)
        // The chips sit in the list's top inset, not above it: the list stays the page's scroll
        // view, so the navigation bar's scroll edge treats it, not the chips' own scroll view.
        return Group {
            if sections.isEmpty {
                ContentUnavailableView.search(text: search)
            } else {
                List {
                    ForEach(sections, id: \.category) { section in
                        Section(section.category.title) {
                            ForEach(section.rows) { row in
                                NavigationLink(value: row.source == .personal ? ConnectorRoute.personal(row.key) : .team(row.key)) {
                                    CatalogRowView(row: row, teamId: teamId) { start($0) }
                                }
                            }
                        }
                        .listRowBackground(Theme.surface)
                    }
                }
                .scrollContentBackground(.hidden)
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            chips.background(Theme.canvas)
        }
    }

    /// All, then every category the catalog has rows in. A second tap on a chip goes back to All.
    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(String(localized: "All"), selected: category == nil, id: "all") { category = nil }
                ForEach(ConnectorCatalog.categories(rows), id: \.self) { item in
                    chip(item.title, selected: category == item, id: item.rawValue) {
                        category = category == item ? nil : item
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
    }

    private func chip(_ title: String, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
        InboxOption(title: title, primary: selected, height: 32, size: 14, action: action)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("connector-chip-\(id)")
    }

    private func start(_ connector: Connector) {
        connectors.start(connector, teamId: teamId) { formTarget = $0 }
    }
}
