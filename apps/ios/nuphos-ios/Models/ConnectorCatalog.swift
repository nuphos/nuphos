import Foundation

/// The Connectors page's catalog (#6415): the member's own accounts and the team's connectors side
/// by side, one row per service, grouped by the catalog's categories. Kept apart from the views so
/// the grouping, the order and the count on the "connected" entry are tested once.
enum ConnectorCatalog {
    struct Row: Identifiable, Equatable, Sendable {
        enum Source: Hashable, Sendable { case personal, team }
        /// The one capsule a row shows.
        enum Status: Equatable, Sendable { case connect, connected, reconnect }

        let source: Source
        let key: String
        let title: String
        let logo: String
        let category: Connector.Category
        /// Accounts (personal) or bindings (team) on this service.
        let count: Int
        let status: Status

        var id: String { "\(source == .personal ? "personal" : "team")-\(key)" }
        var isConnected: Bool { status != .connect }
    }

    /// Every row the catalog can list. A team connector the phone cannot start is listed only
    /// once something is bound to it, as the Add catalog always did.
    static func rows(personal: [PersonalCredential], inventory: ConnectorInventory?, teamId: String) -> [Row] {
        let mine = PersonalConnector.providers.map { provider in
            let accounts = PersonalConnector.accounts(personal, provider: provider.key, teamId: teamId)
            return Row(
                source: .personal, key: provider.key, title: provider.title, logo: provider.logo,
                category: provider.category, count: accounts.count,
                status: accounts.isEmpty ? .connect : accounts.contains(where: \.reconnectRequired) ? .reconnect : .connected
            )
        }
        let team = Connector.all.compactMap { connector -> Row? in
            let count = inventory?.bindings(for: connector).count ?? 0
            guard count > 0 || connector.isConnectable else { return nil }
            return Row(
                source: .team, key: connector.key, title: connector.title, logo: connector.logo,
                category: connector.category, count: count, status: count > 0 ? .connected : .connect
            )
        }
        return mine + team
    }

    /// The categories with rows, in catalog order: the chips after All.
    static func categories(_ rows: [Row]) -> [Connector.Category] {
        Connector.Category.allCases.filter { category in rows.contains { $0.category == category } }
    }

    /// Rows by category, narrowed to one category and to a search. A row that needs reconnecting
    /// goes first in its section; the rest keep the catalog's order.
    static func sections(_ rows: [Row], category: Connector.Category?, search: String) -> [(category: Connector.Category, rows: [Row])] {
        let needle = search.trimmingCharacters(in: .whitespaces).lowercased()
        return categories(rows).compactMap { section in
            guard category == nil || category == section else { return nil }
            let items = reconnectFirst(rows.filter {
                $0.category == section
                    && (needle.isEmpty || $0.title.lowercased().contains(needle) || $0.key.contains(needle))
            })
            return items.isEmpty ? nil : (section, items)
        }
    }

    /// The count on the "N connected" entry: the member's own accounts and the team's connections,
    /// counted one by one rather than by service.
    static func connectedCount(_ rows: [Row]) -> Int { rows.reduce(0) { $0 + $1.count } }

    /// A stable sort, so rows that do not need reconnecting keep their order.
    static func reconnectFirst(_ rows: [Row]) -> [Row] {
        rows.filter { $0.status == .reconnect } + rows.filter { $0.status != .reconnect }
    }
}
