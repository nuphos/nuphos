import Foundation
import Testing
@testable import nuphos_ios

@MainActor
enum MessageReactionsTests {
    @Test static func sharedReactionContract() throws {
        struct Example: Decodable {
            let message: ChatMessage
            let expected: [JSONValue]
        }
        let apps = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let file = apps.appending(path: "android/app/src/test/resources/message-reactions.json")
        let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: file))
        #expect(!examples.isEmpty)
        for example in examples {
            #expect(example.message.text == "Hi", "\(example.message.id)")
            let groups = example.message.reactions
            #expect(groups.count == example.expected.count, "\(example.message.id)")
            for (group, expected) in zip(groups, example.expected) {
                #expect(group.emoji == expected["emoji"]?.stringValue)
                let reactors = try #require(expected["by"]?.arrayValue)
                #expect(group.by.count == reactors.count)
                for (reactor, person) in zip(group.by, reactors) {
                    #expect(reactor.type == person["type"]?.stringValue)
                    #expect(reactor.id == person["id"]?.stringValue)
                    #expect(reactor.name == person["name"]?.stringValue)
                }
            }
        }
    }

    @Test static func run() async {
        readsReactionsOnMessages()
        aChatPostKeepsItsReactions()
        addsAndTakesBackTheViewersOwn()
        namesWhoReacted()
        await showsAChangeAtOnce()
        await takesBackAChangeThatFails()
        await aChipTapTogglesTheViewer()
        await pickingAnEmojiAlreadyGivenKeepsIt()
        await aNewerServerCopyWins()
        await aViewerWhoMayOnlyLookChangesNothing()
        remembersRecentEmojiNewestFirst()
        tellsPickedEmojiFromDigits()
        encodesTheEmojiInThePath()
        print("Message reactions passed")
    }

    private static let mei = MessageReaction.Reactor(type: "user", id: "u-mei", name: "Mei Tan")
    private static let jonas = MessageReaction.Reactor(type: "user", id: "u-jonas", name: "Jonas Berg")
    private static let me = MessageReaction.Reactor(type: "user", id: "u-me", name: "Alex Kim")

    private static func decode(_ json: String) -> ChatMessage {
        try! JSONDecoder().decode(ChatMessage.self, from: Data(json.utf8))
    }

    private static func readsReactionsOnMessages() {
        let message = decode("""
        {"id":"m1","role":"assistant","parts":[{"type":"text","text":"Done."}],
         "reactions":[{"emoji":"👍","by":[{"type":"user","id":"u-mei","name":"Mei Tan"},{"type":"agent","id":"a-1"}]},
                      {"emoji":"🎉","by":[{"type":"user","id":"u-jonas","name":"Jonas Berg"}]}]}
        """)
        #expect(message.reactions.map(\.emoji) == ["👍", "🎉"])
        #expect(message.reactions[0].by == [mei, .init(type: "agent", id: "a-1", name: "")])
        #expect(decode(#"{"id":"m2","role":"user","parts":[]}"#).reactions.isEmpty)
        // Reactions are the server's: a message sent back never carries them.
        let sent = try! JSONEncoder().encode(message)
        #expect(!String(decoding: sent, as: UTF8.self).contains("reactions"))
    }

    private static func aChatPostKeepsItsReactions() {
        let message = decode("""
        {"id":"p1","role":"user","parts":[{"type":"text","text":"Ship it"}],
         "metadata":{"version":1,"sentAt":"2026-11-03T09:00:00.000Z","sender":{"type":"user","id":"u-mei","displayName":"Mei Tan"}},
         "reactions":[{"emoji":"🚀","by":[{"type":"user","id":"u-jonas","name":"Jonas Berg"}]}]}
        """)
        #expect(ChannelPost(message)?.reactions == [MessageReaction(emoji: "🚀", by: [jonas])])
    }

    private static func addsAndTakesBackTheViewersOwn() {
        let start = [MessageReaction(emoji: "👍", by: [mei]), MessageReaction(emoji: "👀", by: [me])]
        let added = MessageReaction.with(start, emoji: "👍", viewer: me, add: true)
        #expect(added == [MessageReaction(emoji: "👍", by: [mei, me]), MessageReaction(emoji: "👀", by: [me])])
        // Taking back the last one removes the chip; a new emoji goes last.
        let removed = MessageReaction.with(added, emoji: "👀", viewer: me, add: false)
        #expect(removed == [MessageReaction(emoji: "👍", by: [mei, me])])
        #expect(MessageReaction.with(removed, emoji: "🎉", viewer: me, add: true).map(\.emoji) == ["👍", "🎉"])
        // Adding twice keeps the viewer once.
        #expect(MessageReaction.with(added, emoji: "👍", viewer: me, add: true) == added)
    }

    private static func namesWhoReacted() {
        let group = MessageReaction(emoji: "👀", by: [me, mei])
        #expect(group.includes(me))
        #expect(!group.includes(jonas))
        #expect(!group.includes(nil))
        #expect(group.label(viewer: me) == "You and Mei Tan reacted with 👀")
        #expect(group.label(viewer: nil) == "Alex Kim and Mei Tan reacted with 👀")
    }

    /// Saves that answer when told: the change shows before the server takes it.
    private final class Server {
        var calls: [(String, String, Bool)] = []
        var fails = false
        var gate: CheckedContinuation<Void, Never>?

        func save(_ messageId: String, _ emoji: String, _ add: Bool) async throws {
            calls.append((messageId, emoji, add))
            await withCheckedContinuation { gate = $0 }
            if fails { throw URLError(.badServerResponse) }
        }

        func answer() async {
            while gate == nil { await Task.yield() }
            gate?.resume()
            gate = nil
        }
    }

    private static func store(_ server: Server, viewer: MessageReaction.Reactor? = me) -> MessageReactions {
        let reactions = MessageReactions(save: server.save)
        reactions.viewer = viewer
        return reactions
    }

    private static func showsAChangeAtOnce() async {
        let server = Server()
        let reactions = store(server)
        let base = [MessageReaction(emoji: "👍", by: [mei])]
        let saving = Task { await reactions.set("👍", on: "m1", server: base, add: true) }
        await Task.yield()
        #expect(reactions.shown("m1", server: base) == [MessageReaction(emoji: "👍", by: [mei, me])])
        await server.answer()
        await saving.value
        #expect(server.calls.count == 1 && server.calls[0] == ("m1", "👍", true))
        // Until the server's copy changes, the change stands; then the server's copy is shown.
        #expect(reactions.shown("m1", server: base) == [MessageReaction(emoji: "👍", by: [mei, me])])
        let fresh = [MessageReaction(emoji: "👍", by: [mei, me]), MessageReaction(emoji: "🎉", by: [jonas])]
        #expect(reactions.shown("m1", server: fresh) == fresh)
        #expect(reactions.failure == nil)
    }

    private static func takesBackAChangeThatFails() async {
        let server = Server()
        server.fails = true
        let reactions = store(server)
        let base = [MessageReaction(emoji: "👍", by: [mei])]
        let saving = Task { await reactions.set("🎉", on: "m1", server: base, add: true) }
        await Task.yield()
        #expect(reactions.shown("m1", server: base).count == 2)
        await server.answer()
        await saving.value
        #expect(reactions.shown("m1", server: base) == base)
        #expect(reactions.failure == "Could not save reaction")
    }

    private static func aChipTapTogglesTheViewer() async {
        let server = Server()
        let reactions = store(server)
        let base = [MessageReaction(emoji: "👍", by: [mei, me])]
        let first = Task { await reactions.toggle(base[0], on: "m1", server: base) }
        await server.answer()
        await first.value
        #expect(reactions.shown("m1", server: base) == [MessageReaction(emoji: "👍", by: [mei])])
        let second = Task { await reactions.toggle(MessageReaction(emoji: "👍", by: [mei]), on: "m1", server: base) }
        await server.answer()
        await second.value
        #expect(server.calls.map(\.2) == [false, true])
        #expect(reactions.shown("m1", server: base) == [MessageReaction(emoji: "👍", by: [mei, me])])
    }

    private static func pickingAnEmojiAlreadyGivenKeepsIt() async {
        let server = Server()
        let reactions = store(server)
        let base = [MessageReaction(emoji: "👀", by: [me])]
        await reactions.pick("👀", on: "m1", server: base)
        #expect(server.calls.isEmpty)
        #expect(reactions.shown("m1", server: base) == base)
        UserDefaults.standard.removeObject(forKey: RecentReactions.key)
    }

    private static func aNewerServerCopyWins() async {
        let server = Server()
        let reactions = store(server)
        let base: [MessageReaction] = []
        let saving = Task { await reactions.set("👍", on: "m1", server: base, add: true) }
        await Task.yield()
        // A copy read before the save answered still shows the change.
        let stale = [MessageReaction(emoji: "🎉", by: [jonas])]
        #expect(reactions.shown("m1", server: stale) == [MessageReaction(emoji: "👍", by: [me])])
        await server.answer()
        await saving.value
        #expect(reactions.shown("m1", server: stale) == stale)
    }

    private static func aViewerWhoMayOnlyLookChangesNothing() async {
        let server = Server()
        let reactions = store(server, viewer: nil)
        let base = [MessageReaction(emoji: "👍", by: [mei])]
        await reactions.set("👍", on: "m1", server: base, add: true)
        #expect(server.calls.isEmpty)
        #expect(reactions.shown("m1", server: base) == base)
    }

    private static func remembersRecentEmojiNewestFirst() {
        let suite = "MessageReactionsTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(RecentReactions.list(defaults) == ["👍", "❤️", "😂", "🎉", "👀", "✅"])
        RecentReactions.remember("🚀", in: defaults)
        RecentReactions.remember("👀", in: defaults)
        #expect(RecentReactions.list(defaults) == ["👀", "🚀", "👍", "❤️", "😂", "🎉", "✅"])
        RecentReactions.remember("🙏", in: defaults)
        RecentReactions.remember("🔥", in: defaults)
        #expect(RecentReactions.list(defaults).count == RecentReactions.max)
        #expect(RecentReactions.list(defaults).first == "🔥")
        #expect(!RecentReactions.list(defaults).contains("✅"))
    }

    private static func tellsPickedEmojiFromDigits() {
        #expect(Character("👍").isPickedEmoji)
        #expect(Character("❤️").isPickedEmoji)
        #expect(Character("👍🏽").isPickedEmoji)
        #expect(Character("1️⃣").isPickedEmoji)
        #expect(!Character("1").isPickedEmoji)
        #expect(!Character("#").isPickedEmoji)
        #expect(!Character("a").isPickedEmoji)
    }

    private static func encodesTheEmojiInThePath() {
        let path = AgentChatAPI.reactionPath(sessionId: "s1", messageId: "m1", emoji: "👍")
        let url = URL(string: "https://nuphos.test/")!.appending(path: path)
        #expect(url.absoluteString == "https://nuphos.test/agent/conversations/s1/messages/m1/reactions/%F0%9F%91%8D")
    }
}
