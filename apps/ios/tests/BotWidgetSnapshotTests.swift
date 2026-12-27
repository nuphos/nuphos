import Foundation

@main
enum BotWidgetSnapshotTests {
    static func main() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func bot(_ name: String, _ state: BotWidgetSnapshot.State, minutesAgo: Double) -> BotWidgetSnapshot.Bot {
            BotWidgetSnapshot.Bot(teamId: "t", sessionId: name, botId: name, name: name, avatar: nil, avatarBackground: nil,
                                  runtime: nil, lastActiveAt: now.addingTimeInterval(-minutesAgo * 60), lastMessage: nil, state: state)
        }
        var snapshot = BotWidgetSnapshot(bots: [
            bot("read", .read, minutesAgo: 1),
            bot("running", .running, minutesAgo: 2),
            bot("unread-old", .unread, minutesAgo: 30),
            bot("unread-new", .unread, minutesAgo: 3),
            bot("waiting-new", .waiting, minutesAgo: 4),
            bot("waiting-old", .waiting, minutesAgo: 50),
        ])

        // Small picks the question that has waited longest, then the newest unread reply.
        precondition(snapshot.automaticBot?.name == "waiting-old")
        snapshot.bots.removeAll { $0.state == .waiting }
        precondition(snapshot.automaticBot?.name == "unread-new")
        // A turn alone waits on nobody: All caught up.
        snapshot.bots.removeAll { $0.state == .unread }
        precondition(snapshot.automaticBot == nil)

        // Medium sorts by state, then newest first.
        snapshot.bots = [bot("read", .read, minutesAgo: 1), bot("unread", .unread, minutesAgo: 9),
                         bot("waiting", .waiting, minutesAgo: 5), bot("running", .running, minutesAgo: 7),
                         bot("waiting-new", .waiting, minutesAgo: 2)]
        precondition(snapshot.ranked.map(\.name) == ["waiting-new", "waiting", "running", "unread", "read"], "\(snapshot.ranked.map(\.name))")
        precondition(snapshot.recent.map(\.name) == ["read", "waiting-new", "waiting", "running", "unread"])

        // Medium: picked Bots first, in the order picked, then the ranking fills three; a gone pick is skipped.
        precondition(snapshot.columns(picked: []).map(\.name) == ["waiting-new", "waiting", "running"])
        precondition(snapshot.columns(picked: ["t/read"]).map(\.name) == ["read", "waiting-new", "waiting"])
        precondition(snapshot.columns(picked: ["t/unread", "t/gone", "t/read"]).map(\.name) == ["unread", "read", "waiting-new"])

        // The bubble shows the first paragraph as plain text.
        precondition(BotWidgetSnapshot.plain("**Q4 brief** is [ready](https://example.com).\n\nDetails follow.") == "Q4 brief is ready.")
        precondition(BotWidgetSnapshot.plain(String(repeating: "a", count: 400)).count == 280)
        // Two lone tildes in the first paragraph stay as written, as in the chat (#7815); `~~` still strikes.
        let tildes = BotWidgetSnapshot.plain("Moved ~/a and~/b, about ~3 GB.\n\nDetails follow.")
        precondition(tildes == "Moved ~/a and~/b, about ~3 GB.", "plain kept \(tildes)")
        let struck = BotWidgetSnapshot.plain("~~old~~ new")
        precondition(struck == "old new", "plain kept \(struck)")
        // The viewer's own message is never the Bot's post (#6570).
        precondition(BotWidgetSnapshot.post("**Done**", mine: nil) == "Done" && BotWidgetSnapshot.post("**Done**", mine: false) == "Done")
        precondition(BotWidgetSnapshot.post("Thanks!", mine: true) == nil)
        print("Bot widget snapshot passed")
    }
}
