import Foundation

/// What the CarPlay list shows (#7673): the Bots as the widgets list them, split into
/// the ones that want the driver and the rest. Pure, so `tests/CarPlayBotsTests.swift`
/// checks it without a simulator.
enum CarPlayBots {
    /// CarPlay lists stay short; a driver does not scroll.
    static let maxRows = 8

    struct Sections: Equatable {
        /// A question waits on the viewer, or a reply is unread.
        var needsYou: [BotWidgetSnapshot.Bot]
        /// A turn runs, or the Bot is caught up: the most recent first.
        var recent: [BotWidgetSnapshot.Bot]
    }

    static func sections(of snapshot: BotWidgetSnapshot?) -> Sections {
        let bots = snapshot?.ranked ?? []
        let asking = bots.filter { $0.state == .waiting || $0.state == .unread }.prefix(maxRows)
        let rest = bots.filter { $0.state == .running || $0.state == .read }.sorted { $0.lastActiveAt > $1.lastActiveAt }
        return Sections(needsYou: Array(asking), recent: Array(rest.prefix(maxRows - asking.count)))
    }

    /// The row's second line: the state, then the time of a reply.
    static func status(of bot: BotWidgetSnapshot.Bot, now: Date = .now) -> String {
        switch bot.state {
        case .waiting: String(localized: "Needs you")
        case .running: String(localized: "Working")
        case .unread: String(localized: "New reply · \(bot.lastActiveAt.formatted(date: .omitted, time: .shortened))")
        case .read: bot.lastActiveAt.formatted(.relative(presentation: .named, unitsStyle: .abbreviated))
        }
    }
}
