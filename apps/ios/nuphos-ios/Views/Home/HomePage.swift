import SwiftUI

/// Home opens on Bots, even before the first Bot is created.
enum HomePage: String, CaseIterable, Identifiable {
    case chats, agent, inbox, runtimes, connectors

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .chats: "Bots"
        case .agent: "Tasks"
        case .inbox: "Inbox"
        case .runtimes: "Runtimes"
        case .connectors: "Connectors"
        }
    }

    var systemImage: String {
        switch self {
        case .chats: "bubble.left.and.bubble.right"
        case .agent: "sparkles"
        case .inbox: "tray"
        case .runtimes: "cpu"
        case .connectors: "app.connected.to.app.below.fill"
        }
    }
}

extension HomePage {
    /// Chats and Agents: the two tabs of the home list.
    var isHomeList: Bool { self == .chats || self == .agent }
}
