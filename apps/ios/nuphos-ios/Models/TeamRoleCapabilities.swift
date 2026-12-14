import Foundation

/// One thing a team role may do. `minRole` is the lowest role allowed; each role can do everything the
/// roles below it can.
struct TeamRoleCapability: Equatable, Sendable {
    let id: String
    let minRole: String

    /// Lowest first, so a role's index says which rows it reaches.
    static let roleOrder = ["VIEWER", "EDITOR", "ADMINISTRATOR"]

    /// Row for row the Desktop table in `apps/desktop/src/types/team-role-capabilities.ts`, which the
    /// backend checks against the route gates (#6839). `TeamRoleCapabilitiesTests` fails when they drift apart.
    static let all: [TeamRoleCapability] = [
        .init(id: "view-team", minRole: "VIEWER"),
        .init(id: "chat", minRole: "VIEWER"),
        .init(id: "query-databases", minRole: "VIEWER"),
        .init(id: "use-credentials", minRole: "EDITOR"),
        .init(id: "edit-shared-work", minRole: "EDITOR"),
        .init(id: "change-databases", minRole: "EDITOR"),
        .init(id: "change-monitors", minRole: "EDITOR"),
        .init(id: "write-team-knowledge", minRole: "EDITOR"),
        .init(id: "create-triggers", minRole: "EDITOR"),
        .init(id: "rename-team", minRole: "EDITOR"),
        .init(id: "connect-integrations", minRole: "ADMINISTRATOR"),
        .init(id: "manage-members", minRole: "ADMINISTRATOR"),
        .init(id: "manage-team-settings", minRole: "ADMINISTRATOR"),
    ]

    /// Whether `role` reaches a row that needs `minRole`; a role the app does not know reaches none.
    static func reaches(_ role: String?, _ minRole: String) -> Bool {
        guard let role, let rank = roleOrder.firstIndex(of: role), let needed = roleOrder.firstIndex(of: minRole) else { return false }
        return rank >= needed
    }

    /// What `role` can and can't do, each in table order.
    static func split(for role: String?) -> (can: [TeamRoleCapability], cannot: [TeamRoleCapability]) {
        (all.filter { reaches(role, $0.minRole) }, all.filter { !reaches(role, $0.minRole) })
    }

    /// One line on what `role` may do, Desktop's words for it; nil for a role the app does not know.
    static func summary(_ role: String?) -> String? {
        switch role {
        case "ADMINISTRATOR": return String(localized: "Everything an Editor can do, plus members, integrations and team settings.")
        case "EDITOR": return String(localized: "Edits the team’s shared work and uses its credentials, but can’t connect integrations or manage members.")
        case "VIEWER": return String(localized: "Sees the team’s work, chats with Bots and runs read-only database queries, but can’t edit shared work or use cloud, Kubernetes or Git credentials.")
        default: return nil
        }
    }

    /// The same words Desktop shows for the row.
    var label: String {
        switch id {
        case "view-team": return String(localized: "See the team’s members, Boards, dashboards and connected accounts")
        case "chat": return String(localized: "Chat with Bots and work in tasks")
        case "query-databases": return String(localized: "Run read-only queries on the team’s databases")
        case "use-credentials": return String(localized: "Use the team’s cloud, Kubernetes and Git credentials")
        case "edit-shared-work": return String(localized: "Create and edit Boards, designs, architecture diagrams and team dashboards")
        case "change-databases": return String(localized: "Draft, approve and run database changes")
        case "change-monitors": return String(localized: "Add, change and pause uptime monitors")
        case "write-team-knowledge": return String(localized: "Write the team’s skills, instructions and memories")
        case "create-triggers": return String(localized: "Create Triggers that start work on a schedule or an event")
        case "rename-team": return String(localized: "Rename the team and change its picture")
        case "connect-integrations": return String(localized: "Connect or remove cloud accounts, clusters, databases and other integrations")
        case "manage-members": return String(localized: "Invite people, change roles and remove members")
        case "manage-team-settings": return String(localized: "Manage webhooks, MCP servers, runtimes and allowed email domains")
        default: return id
        }
    }
}
