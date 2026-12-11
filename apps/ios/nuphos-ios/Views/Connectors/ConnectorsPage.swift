import SwiftUI

/// Connectors, split as the desktop's Manage connections is: "My connections", the member's own
/// accounts, which any member manages; and "Shared with the team", what is bound, grouped the way
/// the desktop's catalog groups it, plus the "Add connector" entry point. Administrators can add a
/// team connector from here; everyone else reads, and is told who can add one.
struct ConnectorsPage: View {
    enum Tab: Hashable { case mine, shared }

    @Environment(AgentStore.self) private var store
    @Environment(ConnectorsStore.self) private var connectors

    @State private var adding = false
    @State private var tab: Tab = .mine

    private var team: Team? { store.selectedTeam }
    private var canConnect: Bool { team?.isAdministrator == true }

    var body: some View {
        @Bindable var connectors = connectors

        tabs
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
            .sheet(isPresented: $adding) {
                AddConnectorSheet(teamId: team?.id ?? "")
                    .environment(connectors)
            }
            .alert(
                "Couldn't connect",
                isPresented: Binding(get: { connectors.connectError != nil }, set: { if !$0 { connectors.connectError = nil } })
            ) {
                Button("OK") { connectors.connectError = nil }
            } message: {
                Text(connectors.connectError ?? "")
            }
            .task(id: team?.id) {
                if let id = team?.id { await connectors.load(teamId: id) }
            }
            .refreshable {
                if let id = team?.id { await connectors.load(teamId: id, force: true) }
            }
    }

    private var tabs: some View {
        VStack(spacing: 0) {
            Picker("Connections", selection: $tab) {
                Text("My connections").tag(Tab.mine)
                Text("Shared with the team").tag(Tab.shared)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)

            switch tab {
            case .mine:
                if let id = team?.id {
                    PersonalConnectionsList(teamId: id)
                        .frame(maxHeight: .infinity)
                } else {
                    Spacer()
                }
            case .shared:
                content
                    .frame(maxHeight: .infinity)
            }
        }
    }

    /// A reload failure with a list already on screen keeps the list: the
    /// rows are still true, and pull-to-refresh is the retry.
    @ViewBuilder
    private var content: some View {
        if connectors.inventory != nil {
            list
        } else if case .failed(let message) = connectors.phase {
            ContentUnavailableView {
                Label("Couldn't load connectors", image: "lucide-wifi-off")
            } description: {
                Text(message)
            } actions: {
                Button("Try again") {
                    if let id = team?.id { Task { await connectors.load(teamId: id, force: true) } }
                }
                .buttonStyle(.bordered)
            }
        } else {
            ProgressView().tint(Theme.muted)
        }
    }

    private var sections: [(category: Connector.Category, connectors: [Connector])] {
        connectors.inventory?.boundSections ?? []
    }

    @ViewBuilder
    private var list: some View {
        if sections.isEmpty {
            // A scroll view, so the empty state can be pulled to refresh.
            ScrollView {
                ContentUnavailableView {
                    Label("No connectors yet", image: "lucide-blocks")
                } description: {
                    Text(canConnect
                         ? "Connect a cloud account or an integration so Bots and tasks can work in it."
                         : "A team administrator can connect cloud accounts and integrations.")
                } actions: {
                    if canConnect {
                        Button("Add connector") { adding = true }
                            .prominentButton()
                    }
                }
                .containerRelativeFrame(.vertical) { height, _ in height * 0.8 }
            }
        } else {
            List {
                ForEach(sections, id: \.category) { section in
                    Section(section.category.title) {
                        ForEach(section.connectors) { connector in
                            ForEach(connectors.inventory?.bindings(for: connector) ?? []) { binding in
                                BindingRow(connector: connector, binding: binding)
                            }
                        }
                    }
                    .listRowBackground(Theme.surface)
                }

                if canConnect {
                    Section {
                        Button {
                            adding = true
                        } label: {
                            Label("Add connector", image: "lucide-plus")
                                .font(.system(size: 15))
                                .foregroundStyle(Theme.brandText)
                        }
                    }
                    .listRowBackground(Theme.surface)
                } else {
                    Section {} footer: {
                        Text("A team administrator can connect cloud accounts and integrations.")
                    }
                }
            }
            .scrollContentBackground(.hidden)
        }
    }
}

private struct BindingRow: View {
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
