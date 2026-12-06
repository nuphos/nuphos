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

        // A push about a thread the Bot dispatched turns that Bot unread and leaves its post alone; a waiting question stays.
        var dispatched = bot("research", .read, minutesAgo: 10)
        dispatched.lastMessage = "Earlier reply"
        dispatched.threadIds = ["thread-1"]
        let withThread = BotWidgetSnapshot(bots: [dispatched, bot("other", .read, minutesAgo: 20)])
        let patched = withThread.patched(sessionId: "thread-1", text: "The thread's own reply")
        precondition(patched?.bots.map(\.state) == [.unread, .read], "\(String(describing: patched?.bots.map(\.state)))")
        precondition(patched?.bots[0].lastMessage == "Earlier reply")
        precondition(patched?.bots[0].lastActiveAt == dispatched.lastActiveAt)
        precondition(withThread.patched(sessionId: "unknown", text: "x") == nil)
        var asking = dispatched
        asking.state = .waiting
        precondition(BotWidgetSnapshot(bots: [asking]).patched(sessionId: "thread-1", text: "x")?.bots[0].state == .waiting)
        // The Bot's own chat still takes the post.
        let own = withThread.patched(sessionId: "research", text: "**New** reply")
        precondition(own?.bots[0].state == .unread && own?.bots[0].lastMessage == "New reply")
        print("Bot widget snapshot passed")
    }
}
