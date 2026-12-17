import Foundation
import Testing
@testable import nuphos_ios

enum BotChatFallbackTests {
    @Test static func collectsDirectAndNestedSubTasksOnly() {
        let rows = [
            conversation("bot", avatar: "02-leonardo"),
            conversation("chat", parent: "bot", kind: "channel"),
            conversation("kid", parent: "bot"),
            conversation("grandkid", parent: "kid"),
            conversation("sub-bot", parent: "bot", avatar: "01-pair"),
            conversation("other", parent: "other-bot"),
        ]
        let ids = Set(BotChatFallback.descendants(of: "bot", in: rows).map(\.sessionId))
        #expect(ids == ["kid", "grandkid"])
    }

    @Test static func detectsBottomRunningTaskCard() {
        let ref = EntityRef(kind: .thread, id: "kid-1")
        let running = ResolvedEntity(kind: .thread, id: "kid-1", accessible: true, title: "Draft checklist", status: "running")
        let done = ResolvedEntity(kind: .thread, id: "kid-1", accessible: true, title: "Draft checklist", status: "idle")
        var postWithCard = ChannelPost(id: "p1", senderId: "bot", isAgent: true, name: "Orbit", text: "On it", sentAt: .now)
        postWithCard.refs = [ref]
        let plainPost = ChannelPost(id: "p2", senderId: "u1", isAgent: false, name: "Alex", text: "Any update?", sentAt: .now)

        #expect(BotChatFallback.hasBottomRunningTaskCard(posts: [postWithCard], entities: [ref: running]))
        #expect(!BotChatFallback.hasBottomRunningTaskCard(posts: [postWithCard], entities: [ref: done]))
        // A newer post after the card means the running Task card is no longer at the bottom.
        #expect(!BotChatFallback.hasBottomRunningTaskCard(posts: [postWithCard, plainPost], entities: [ref: running]))
    }

    @Test static func fallbackTriggersAndSuppressesCorrectly() {
        let bot = conversation("bot", avatar: "02-leonardo")
        let kid = conversation("kid", parent: "bot")
        let waitingKid = conversation("kid-wait", parent: "bot", waiting: true)
        let idle = observation(#"{"schemaVersion":2,"epoch":"e","revision":1,"state":"idle","phase":"idle"}"#)
        let activeUnscoped = observation(#"{"schemaVersion":2,"epoch":"e","revision":2,"state":"active","phase":"working","channelIds":[]}"#)
        let activeOtherChannel = observation(#"{"schemaVersion":2,"epoch":"e","revision":2,"state":"active","phase":"working","channelIds":["other-chat"]}"#)
        let activeHere = observation(#"{"schemaVersion":2,"epoch":"e","revision":3,"state":"active","phase":"working","channelIds":["chat-1"]}"#)
        let heldOnRequest = observation(#"{"schemaVersion":2,"epoch":"e","revision":4,"state":"active","phase":"working","channelIds":[],"requests":[{"waitId":"w1","kind":"agent-permission"}]}"#)

        // Group chat (botId == nil): never shows fallback.
        #expect(!BotChatFallback.shouldShow(
            botId: nil, channelId: "chat-1", botRow: bot, botObservation: activeUnscoped, botPresenceState: "busy",
            descendants: [kid], observationOf: { _ in activeUnscoped }, indicatorOf: { _ in .turn },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Main Task running without channelIds: shows fallback.
        #expect(BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: activeUnscoped, botPresenceState: nil,
            descendants: [], observationOf: { _ in nil }, indicatorOf: { _ in .none },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Main Task answering a different group channel: suppressed in this 1:1 chat.
        #expect(!BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: activeOtherChannel, botPresenceState: nil,
            descendants: [], observationOf: { _ in nil }, indicatorOf: { _ in .none },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Main Task typing in this channel: suppressed (live working row handles it).
        #expect(!BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: activeHere, botPresenceState: nil,
            descendants: [], observationOf: { _ in nil }, indicatorOf: { _ in .none },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Main Task held on a pending request: suppressed.
        #expect(!BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: heldOnRequest, botPresenceState: nil,
            descendants: [], observationOf: { _ in nil }, indicatorOf: { _ in .none },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Main Task idle, child Task running, no bottom running card: shows fallback.
        #expect(BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: idle, botPresenceState: nil,
            descendants: [kid], observationOf: { _ in activeUnscoped }, indicatorOf: { _ in .turn },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Same running child Task, but bottom running Task card is already visible: suppressed.
        #expect(!BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: idle, botPresenceState: nil,
            descendants: [kid], observationOf: { _ in activeUnscoped }, indicatorOf: { _ in .turn },
            hasLiveTyping: false, hasBottomRunningTaskCard: true, isWaking: false
        ))

        // Child Task waiting on user input only: suppressed.
        #expect(!BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: idle, botPresenceState: nil,
            descendants: [waitingKid], observationOf: { _ in activeUnscoped }, indicatorOf: { _ in .waiting },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: false
        ))

        // Waking computer already shows "Starting computer…": suppressed.
        #expect(!BotChatFallback.shouldShow(
            botId: "bot", channelId: "chat-1", botRow: bot, botObservation: nil, botPresenceState: "busy",
            descendants: [], observationOf: { _ in nil }, indicatorOf: { _ in .none },
            hasLiveTyping: false, hasBottomRunningTaskCard: false, isWaking: true
        ))

        // ChannelPost.items appends fallback typing item when typing is empty and yields to live typing.
        let agent = ChannelAgent(sessionId: "bot", title: "Orbit", ownerId: "u1")
        let fallbackItems = ChannelPost.items(posts: [], events: [], typing: [], fallback: agent)
        #expect(fallbackItems.last?.item == .typing([agent], fallback: true))
        let liveItems = ChannelPost.items(posts: [], events: [], typing: [agent], fallback: agent)
        #expect(liveItems.last?.item == .typing([agent], fallback: false))
    }

    private static func observation(_ json: String) -> RuntimeObservation {
        RuntimeObservation(snapshot: JSONValue.parse(json)!, observedAt: 100)
    }

    private static func conversation(_ id: String, parent: String? = nil, avatar: String? = nil, kind: String? = nil, waiting: Bool = false) -> AgentConversation {
        var fields: [String] = [
            "\"sessionId\":\"\(id)\"",
            "\"title\":\"\(id)\"",
            "\"firstMessage\":\"\"",
            "\"messageCount\":1",
            "\"createdAt\":\"2026-11-08T08:00:00Z\"",
            "\"lastActiveAt\":\"2026-11-08T09:00:00Z\"",
            "\"agentRuntime\":\"codex\""
        ]
        if let parent { fields.append("\"parentSessionId\":\"\(parent)\"") }
        if let avatar { fields.append("\"avatar\":\"\(avatar)\"") }
        if let kind { fields.append("\"kind\":\"\(kind)\"") }
        if waiting {
            fields.append("\"inputRequests\":[{\"id\":\"q1\",\"category\":\"choice\",\"question\":\"Pick?\",\"status\":\"open\",\"askedAt\":\"2026-11-08T09:00:00Z\"}]")
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(AgentConversation.self, from: Data("{\(fields.joined(separator: ","))}".utf8))
    }
}
