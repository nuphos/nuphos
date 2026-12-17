import Foundation
import Testing
@testable import nuphos_ios

/// The lookups and cached lists the Bots page reads per row (#6513), and the rows Tasks lists.
@MainActor
enum HomeListIndexTests {
    @Test static func run() {
        datesParseAsTheISO8601FormatterDid()
        aBotToBotChatIsNotListed()
        aRestoredListAnswersFromItsIndexes()
        tasksLeaveOutBotsAndWhatTheyDispatched()
        groupAndBotToBotChatsDoNotHideUnchattedBots()
        print("Home list index passed")
    }

    private static func datesParseAsTheISO8601FormatterDid() {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        for raw in ["2026-12-10T04:46:12.651Z", "2026-12-10T04:46:12Z", "2026-12-10T13:46:12.651+09:00", "2026-12-10T13:46:12+09:00"] {
            let expected = fractional.date(from: raw) ?? plain.date(from: raw)
            #expect(expected != nil)
            #expect(NuphosAPI.parseDate(raw) == expected, "\(raw)")
        }
        #expect(NuphosAPI.parseDate("yesterday") == nil)
    }

    private static func row(_ id: String, parent: String? = nil) -> AgentConversation {
        AgentConversation(
            sessionId: id, title: id, messageCount: 1, createdAt: .now,
            lastActiveAt: Date(timeIntervalSince1970: 1_700_000_000), parentSessionId: parent
        )
    }

    /// The owner is not in it, so it is not listed, and the Bot that opened it keeps its own row (#7339).
    private static func aBotToBotChatIsNotListed() {
        func decoded(_ json: String) -> AgentConversation {
            try! JSONDecoder().decode(AgentConversation.self, from: Data(json.utf8))
        }
        let botToBot = decoded(#"{"sessionId":"bot-to-bot","kind":"channel","botToBot":true,"agentSessionIds":["scout","relay"],"faces":[{"id":"scout","name":"Scout","agent":{"avatar":"05-rembrandt"}},{"id":"relay","name":"Relay","agent":{"avatar":"07-ada"}}]}"#)
        let group = decoded(#"{"sessionId":"group","kind":"channel","group":true,"agentSessionIds":["chatted"],"faces":[{"id":"ana","name":"Ana"},{"id":"chatted","name":"Chatted","agent":{"avatar":"02-leonardo"}}]}"#)
        let direct = decoded(#"{"sessionId":"direct","kind":"channel","agentSessionIds":["chatted"],"faces":[{"id":"chatted","name":"Chatted","agent":{"avatar":"02-leonardo"}}]}"#)
        var scout = row("scout"); scout.avatar = "05-rembrandt"
        var chatted = row("chatted"); chatted.avatar = "02-leonardo"
        let token = "bot-to-bot-test-token"
        setenv("NUPHOS_PREVIEW_LAUNCH_CACHE", "bot-to-bot-\(UUID().uuidString)", 1)
        defer { unsetenv("NUPHOS_PREVIEW_LAUNCH_CACHE") }
        LaunchCache.write(LaunchCache.Agents(
            team: Team(id: "team-1", name: "Team", role: "EDITOR"), conversations: [scout, chatted],
            accountKey: LaunchCache.accountKey(token), channels: [botToBot, group, direct], bots: [scout, chatted],
            pins: ["bot-to-bot", "direct"]))
        defer { LaunchCache.clear() }

        let store = AgentStore(token: token, loadsHistory: false)
        #expect(Set(store.botsList.map(\.sessionId)) == ["group", "direct", "scout"])
        #expect(store.pins.map(\.sessionId) == ["direct"])
        #expect(Set(store.widgetBots.map(\.botId)) == ["scout", "chatted"])
        // A notification or a link opens it from here.
        #expect(store.channels.contains { $0.sessionId == "bot-to-bot" })
        store.search = "x"
        #expect(Set(store.nestedBots.map(\.id)) == ["group", "direct", "scout"])
    }

    private static func aRestoredListAnswersFromItsIndexes() {
        var bot1 = row("b1"); bot1.avatar = "05-rembrandt"
        var bot2 = row("b2"); bot2.avatar = "05-rembrandt"
        let thread = row("t1", parent: "b1")
        var chat = row("c1"); chat.kind = "channel"
        chat.faces = [ChatFace(id: "b1", name: "b1", avatarURL: nil, agent: .init(avatar: "05-rembrandt", provider: nil))]
        let token = "list-index-test-token"
        // A preview run reads no launch cache unless a test names one of its own.
        setenv("NUPHOS_PREVIEW_LAUNCH_CACHE", "home-list-index-\(UUID().uuidString)", 1)
        defer { unsetenv("NUPHOS_PREVIEW_LAUNCH_CACHE") }
        LaunchCache.write(LaunchCache.Agents(
            team: Team(id: "team-1", name: "Team", role: "EDITOR"), conversations: [bot1, thread],
            accountKey: LaunchCache.accountKey(token), channels: [chat], bots: [bot1, bot2], pins: ["c1"]))
        defer { LaunchCache.clear() }

        let store = AgentStore(token: token, loadsHistory: false)
        #expect(!store.conversations.isEmpty, "the launch cache was not restored")
        #expect(store.bot(of: chat)?.sessionId == "b1")
        #expect(store.bot(of: thread) == nil)
        #expect(store.threads(of: bot1).map(\.sessionId) == ["t1"])
        #expect(store.threads(of: bot2).isEmpty)
        #expect(store.title(ofSession: "b2") == "b2")
        #expect(store.title(ofSession: "t1") == "t1")
        #expect(store.title(ofSession: "none") == nil)
        #expect(Set(store.botsList.map(\.sessionId)) == ["c1", "b2"])
        #expect(store.pins.map(\.sessionId) == ["c1"])
        #expect(store.isPinned(chat))
        #expect(!store.isPinned(bot2))
        #expect(store.nestedBots.map(\.id) == ["b2"])
        store.search = "x"
        #expect(Set(store.nestedBots.map(\.id)) == ["c1", "b2"])
    }

    /// Tasks lists no Bot and nothing a Bot dispatched, at any depth (#2341): those open from Bots.
    /// The rows that need the viewer come first, then each family by its newest activity.
    private static func tasksLeaveOutBotsAndWhatTheyDispatched() {
        func task(_ id: String, parent: String? = nil, at minute: TimeInterval, bot: Bool = false, asks: Bool = false) -> AgentConversation {
            var task = AgentConversation(
                sessionId: id, title: id, messageCount: 1, createdAt: .now,
                lastActiveAt: Date(timeIntervalSince1970: 1_700_000_000 + minute * 60), parentSessionId: parent
            )
            if bot { task.avatar = "05-rembrandt" }
            if asks { task.inputRequests = [.init(id: "q-\(id)", category: nil, question: "Ship?", options: nil, askedAt: nil)] }
            return task
        }
        // A Bot opened by a Task is still a Bot of its own.
        let bots = [task("lead", at: 0, bot: true), task("docs", at: 0, bot: true), task("helper", parent: "ops", at: 20, bot: true)]
        let staging = task("staging", at: 30, asks: true)
        let history = bots + [
            task("ops", at: 0), task("rollout", parent: "ops", at: 50), staging, task("review", at: 35),
            // What the Bots dispatched: newer than the Tasks, and one asks, yet none of them is listed.
            task("ci", parent: "lead", at: 45, asks: true), task("rerun", parent: "ci", at: 46),
            task("links", parent: "docs", at: 44), task("logs", parent: "helper", at: 21),
        ]
        let token = "tasks-list-test-token"
        setenv("NUPHOS_PREVIEW_LAUNCH_CACHE", "home-list-tasks-\(UUID().uuidString)", 1)
        defer { unsetenv("NUPHOS_PREVIEW_LAUNCH_CACHE") }
        LaunchCache.write(LaunchCache.Agents(
            team: Team(id: "team-1", name: "Team", role: "EDITOR"), conversations: history,
            accountKey: LaunchCache.accountKey(token), channels: [], bots: bots))
        defer { LaunchCache.clear() }

        let store = AgentStore(token: token, loadsHistory: false)
        // The waiting Task leads; the rollout lifts ops above the newer review.
        #expect(store.nestedConversations.map(\.id) == ["staging", "ops", "rollout", "review"])
        #expect(store.indicator(for: staging, team: "team-1") == .waiting, "The waiting Task has no mark")
    }

    private static func groupAndBotToBotChatsDoNotHideUnchattedBots() {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        func decode(_ json: String) -> AgentConversation {
            try! decoder.decode(AgentConversation.self, from: Data(json.utf8))
        }
        let botInGroup = decode(#"{"sessionId":"b-group","title":"Group Bot","avatar":"07-ada","lastActiveAt":"2026-12-10T09:00:00Z"}"#)
        let botInDm = decode(#"{"sessionId":"b-dm","title":"DM Bot","avatar":"05-rembrandt","lastActiveAt":"2026-12-10T09:00:00Z"}"#)
        let botInB2B = decode(#"{"sessionId":"b-b2b","title":"B2B Bot","avatar":"02-leonardo","lastActiveAt":"2026-12-10T09:00:00Z"}"#)
        let dm = decode(#"{"sessionId":"c-dm","kind":"channel","agentSessionIds":["b-dm"],"faces":[{"id":"b-dm","name":"DM Bot","agent":{"avatar":"05-rembrandt"}}],"lastActiveAt":"2026-12-10T09:05:00Z"}"#)
        let group = decode(#"{"sessionId":"c-group","kind":"channel","group":true,"agentSessionIds":["b-group"],"faces":[{"id":"u-ana","name":"Ana"},{"id":"b-group","name":"Group Bot","agent":{"avatar":"07-ada"}}],"lastActiveAt":"2026-12-10T09:06:00Z"}"#)
        let b2b = decode(#"{"sessionId":"c-b2b","kind":"channel","botToBot":true,"agentSessionIds":["b-b2b","b-other"],"faces":[{"id":"b-b2b","name":"B2B Bot","agent":{"avatar":"02-leonardo"}},{"id":"b-other","name":"Other","agent":{"avatar":"03-hopper"}}],"lastActiveAt":"2026-12-10T09:07:00Z"}"#)
        let token = "group-bot-visibility-test-token"
        setenv("NUPHOS_PREVIEW_LAUNCH_CACHE", "group-bot-\(UUID().uuidString)", 1)
        defer { unsetenv("NUPHOS_PREVIEW_LAUNCH_CACHE") }
        LaunchCache.write(LaunchCache.Agents(
            team: Team(id: "team-1", name: "Team", role: "EDITOR"),
            conversations: [botInGroup, botInDm, botInB2B],
            accountKey: LaunchCache.accountKey(token),
            channels: [dm, group, b2b],
            bots: [botInGroup, botInDm, botInB2B],
            pins: []
        ))
        defer { LaunchCache.clear() }

        let store = AgentStore(token: token, loadsHistory: false)
        // A 1:1 chat replaces b-dm, while group and bot-to-bot chats never hide unchatted Bots (#7359, Refs #7339).
        #expect(Set(store.botsList.map(\.sessionId)) == ["c-dm", "c-group", "b-group", "b-b2b"])
    }
}
