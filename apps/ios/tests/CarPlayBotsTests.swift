import Foundation

@main
enum CarPlayBotsTests {
    static func main() {
        func bot(_ id: String, _ state: BotWidgetSnapshot.State, minutesAgo: Double) -> BotWidgetSnapshot.Bot {
            BotWidgetSnapshot.Bot(
                teamId: "t", sessionId: id, botId: id, name: id, avatar: nil, avatarBackground: nil, runtime: nil,
                lastActiveAt: Date(timeIntervalSince1970: 1_800_000_000 - minutesAgo * 60), lastMessage: nil, state: state)
        }
        let snapshot = BotWidgetSnapshot(bots: [
            bot("research", .running, minutesAgo: 1), bot("chief", .unread, minutesAgo: 5), bot("launch", .waiting, minutesAgo: 90),
            bot("inbox", .waiting, minutesAgo: 30), bot("old", .read, minutesAgo: 600),
        ])
        let sections = CarPlayBots.sections(of: snapshot)
        // A question first, then the unread reply; newest first within a state, as the widget ranks.
        precondition(sections.needsYou.map(\.name) == ["inbox", "launch", "chief"], "\(sections.needsYou.map(\.name))")
        // A running turn waits on nobody: it is listed after, newest first, with the caught-up Bots.
        precondition(sections.recent.map(\.name) == ["research", "old"], "\(sections.recent.map(\.name))")
        // Signed out, or no Bots: nothing to list.
        precondition(CarPlayBots.sections(of: nil) == CarPlayBots.Sections(needsYou: [], recent: []))
        // The list stays short, the Bots that want the driver first.
        let many = BotWidgetSnapshot(bots: (0..<20).map { bot("w\($0)", .waiting, minutesAgo: Double($0)) } + (0..<20).map { bot("r\($0)", .read, minutesAgo: Double($0)) })
        let cut = CarPlayBots.sections(of: many)
        precondition(cut.needsYou.count == CarPlayBots.maxRows && cut.recent.isEmpty)
        let some = CarPlayBots.sections(of: BotWidgetSnapshot(bots: [bot("a", .waiting, minutesAgo: 1)] + (0..<20).map { bot("r\($0)", .read, minutesAgo: Double($0)) }))
        precondition(some.needsYou.count + some.recent.count == CarPlayBots.maxRows)
        print("CarPlayBotsTests passed")
    }
}
