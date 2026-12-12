import Foundation
import Intents

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// A backend that answers every request with an empty 200 and records the chat posts and uploads.
private final class PostBackend: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var _posts = 0
    nonisolated(unsafe) private static var _uploads = 0
    static var posts: Int { lock.withLock { _posts } }
    static var uploads: Int { lock.withLock { _uploads } }
    static func reset() { lock.withLock { _posts = 0; _uploads = 0 } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        if request.httpMethod == "POST", url.path.hasSuffix("/channel-messages") { Self.lock.withLock { Self._posts += 1 } }
        if url.path.hasSuffix("/file-transfers") { Self.lock.withLock { Self._uploads += 1 } }
        let reply = url.path.hasSuffix("/conversations/chat")
            ? #"{"kind":"channel","messageCount":0,"timelineEvents":[],"waitingAnswers":[],"faces":[],"messages":[]}"#
            : "{}"
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!,
            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private func row(_ json: String) -> AgentConversation {
    try! JSONDecoder().decode(AgentConversation.self, from: Data(json.utf8))
}

private struct Changed: Error {}

/// The Bots the share sheet suggests (#5732): what a post in a Bot's chat tells iOS, the Bot a
/// suggestion opens, and a shared post that never leaves once the shared sign-in changed.
@main
enum BotShareSuggestionTests {
    @MainActor
    static func main() async {
        aPostNamesTheBotItWentTo()
        aSuggestionOpensItsBot()
        aGoneBotsSuggestionOpensNoBot()
        aListingForgetsGoneBots()
        await aChangedSignInSendsNothing()
        print("Bot share suggestions passed")
    }

    /// The donated message goes to the Bot, in a conversation iOS hands back as the Bot's id.
    static func aPostNamesTheBotItWentTo() {
        let intent = BotShareSuggestions.intent(botId: "bot-1", name: "Dot", image: nil)
        check(intent.conversationIdentifier == "bot-1", "The suggestion is for \(intent.conversationIdentifier ?? "nil")")
        let to = intent.recipients ?? []
        check(to.count == 1 && to[0].displayName == "Dot" && to[0].customIdentifier == "bot-1",
              "The message went to \(to.map(\.displayName))")
    }

    /// A Bot's own id or its 1:1 chat opens the Bot; a group chat, a Task, or nothing does not.
    static func aSuggestionOpensItsBot() {
        let bots = [row(#"{"sessionId":"bot-1","title":"Dot","avatar":"fox"}"#),
                    row(#"{"sessionId":"task-1","title":"A task"}"#)]
        let chats = [row(#"{"sessionId":"dm-1","kind":"channel","faces":[{"id":"bot-1","name":"Dot","agent":{"avatar":"fox"}}]}"#),
                     row(#"{"sessionId":"group-1","kind":"channel","group":true,"faces":[{"id":"bot-1","name":"Dot","agent":{"avatar":"fox"}}]}"#)]
        func open(_ id: String?) -> String? { BotShareSuggestions.botId(for: id, bots: bots, chats: chats) }
        check(open("bot-1") == "bot-1", "A Bot's own suggestion opens \(open("bot-1") ?? "nothing")")
        check(open("dm-1") == "bot-1", "A Bot's chat, as a notification names it, opens \(open("dm-1") ?? "nothing")")
        check(open("group-1") == nil, "A group chat opens a Bot")
        check(open("task-1") == nil, "A Task opens as a Bot")
        check(open("gone") == nil && open(nil) == nil, "An unknown suggestion opens a Bot")
    }

    /// A suggestion for a Bot that is no longer listed (deleted, archived, another workspace's)
    /// opens no Bot, so the viewer picks one; the share never goes to another Bot (#5840).
    static func aGoneBotsSuggestionOpensNoBot() {
        let bots = [row(#"{"sessionId":"bot-1","title":"Dot","avatar":"fox"}"#),
                    row(#"{"sessionId":"bot-2","title":"Pip","avatar":"owl"}"#)]
        let chats = [row(#"{"sessionId":"dm-2","kind":"channel","faces":[{"id":"bot-2","name":"Pip","agent":{"avatar":"owl"}}]}"#),
                     row(#"{"sessionId":"dm-gone","kind":"channel","faces":[{"id":"bot-gone","name":"Old","agent":{"avatar":"cat"}}]}"#)]
        func open(_ id: String?, current: String? = nil) -> String? {
            BotShareSuggestions.destination(for: id, current: current, bots: bots, chats: chats)
        }
        check(open("bot-2") == "bot-2", "A listed Bot's suggestion opens \(open("bot-2") ?? "nothing")")
        check(open("dm-2") == "bot-2", "A listed Bot's chat opens \(open("dm-2") ?? "nothing")")
        check(open("bot-gone") == nil, "A deleted Bot's suggestion opens \(open("bot-gone") ?? "nothing")")
        check(open("dm-gone") == nil, "A deleted Bot's chat opens \(open("dm-gone") ?? "nothing")")
        check(open("bot-gone", current: "bot-2") == "bot-2", "A gone suggestion replaced the Bot already picked")
        check(open(nil) == "bot-1", "A share without a suggestion opens \(open(nil) ?? "nothing")")
        check(open(nil, current: "bot-2") == "bot-2", "A share without a suggestion left the Bot already picked")
    }

    /// A listing of the workspace's Bots forgets the suggestions of every other Bot, and only those (#5840).
    static func aListingForgetsGoneBots() {
        let suite = "BotShareSuggestionTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        BotShareSuggestions.defaults = defaults
        var deleted: [String] = []
        BotShareSuggestions.delete = { deleted += $0 }

        BotShareSuggestions.remember("bot-1")
        BotShareSuggestions.remember("bot-2")
        BotShareSuggestions.remember("bot-other-team")
        BotShareSuggestions.reconcile(keeping: ["bot-1", "bot-3"])
        check(deleted == ["bot-2", "bot-other-team"], "A listing forgot \(deleted)")
        check(BotShareSuggestions.suggested == ["bot-1"], "Still suggested: \(BotShareSuggestions.suggested.sorted())")

        deleted = []
        BotShareSuggestions.reconcile(keeping: ["bot-1"])
        check(deleted.isEmpty, "A listing with nothing gone forgot \(deleted)")

        // Another workspace, with none of these Bots.
        BotShareSuggestions.reconcile(keeping: [])
        check(deleted == ["bot-1"] && BotShareSuggestions.suggested.isEmpty, "Switching workspace forgot \(deleted)")
    }

    /// The share extension checks its sign-in before the post leaves: a changed one
    /// throws, uploads and posts nothing, and an admitted one goes out once.
    @MainActor
    static func aChangedSignInSendsNothing() async {
        URLProtocol.registerClass(PostBackend.self)
        PostBackend.reset()
        // A token of its own: a read here is cached for it, and the other chat tests open "chat" uncached.
        let chat = ChannelSession(token: "bot-share-token", teamId: "team", channelId: "chat", title: "Dot")
        chat.viewerId = "me"
        var refused = false
        do { try await chat.post(ComposerSubmission(text: "https://example.com/article", attachments: [])) { throw Changed() } }
        catch { refused = error is Changed }
        check(refused && PostBackend.posts == 0, "A post left after the sign-in changed")

        // A shared file is not uploaded either.
        refused = false
        let file = ComposerAttachment(name: "photo.jpg", kind: .image(Data([1, 2, 3])))
        do { try await chat.post(ComposerSubmission(text: "A photo", attachments: [file])) { throw Changed() } }
        catch { refused = error is Changed }
        check(refused && PostBackend.uploads == 0 && PostBackend.posts == 0, "A file was uploaded after the sign-in changed")

        do { try await chat.post(ComposerSubmission(text: "Hello", attachments: [])) {} }
        catch { check(false, "An admitted post failed: \(error)") }
        check(PostBackend.posts == 1, "An admitted post went out \(PostBackend.posts) times")
    }
}
