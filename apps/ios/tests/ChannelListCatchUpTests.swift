import Foundation
import Observation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// Stand-ins for what the sources under test only name.
final class Analytics {
    static let shared = Analytics()
    func track(_ event: String, teamID: String? = nil, properties: [String: Any] = [:]) {}
}

@Observable final class AuthSession { var user: NuphosUser? }

/// One workspace with one chat, whose posts are `Self.posts`, listed with that many messages.
/// Counts the chat's reads, each answered after `Self.delay` seconds, or failed while `Self.failing`.
/// It has no change stream; everything else is a 404.
private final class Backend: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var _posts: [String] = []
    nonisolated(unsafe) private static var _reads = 0
    nonisolated(unsafe) private static var _delay = 0.0
    nonisolated(unsafe) private static var _failing = false
    nonisolated(unsafe) private static var _title = "Chat"
    static var posts: [String] {
        get { lock.withLock { _posts } }
        set { lock.withLock { _posts = newValue } }
    }
    static var reads: Int { lock.withLock { _reads } }
    static var delay: Double {
        get { lock.withLock { _delay } }
        set { lock.withLock { _delay = newValue } }
    }

    static var failing: Bool {
        get { lock.withLock { _failing } }
        set { lock.withLock { _failing = newValue } }
    }

    static var title: String {
        get { lock.withLock { _title } }
        set { lock.withLock { _title = newValue } }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let posts = Self.posts
        var code = 404
        var reply = "{}"
        var delay = 0.0
        if url.path.hasSuffix("/teams") {
            code = 200
            reply = #"{"teams":[{"id":"team","name":"Team"}]}"#
        } else if url.path.hasSuffix("/agent/conversations") {
            let chats = query.contains { $0.name == "kind" && $0.value == "channel" } && query.contains { $0.name == "scope" && $0.value == "mine" }
            let row = #"{"sessionId":"chat","teamId":"team","title":"\#(Self.title)","kind":"channel","messageCount":\#(posts.count),"#
                + #""createdAt":"2026-11-03T09:00:00Z","lastActiveAt":"2026-11-03T09:45:00Z"}"#
            code = 200
            reply = #"{"conversations":[\#(chats ? row : "")],"nextCursor":null,"hasMore":false}"#
        } else if url.path.hasSuffix("/agents") {
            code = 200
            reply = #"{"agents":[]}"#
        } else if url.path.hasSuffix("/conversations/chat") {
            Self.lock.withLock { Self._reads += 1 }
            delay = Self.delay
            let messages = posts.map { id in
                #"{"id":"\#(id)","role":"user","parts":[{"type":"text","text":"Post \#(id)"}],"#
                    + #""metadata":{"version":1,"sender":{"type":"user","id":"them","displayName":"Diana Prince"},"#
                    + #""sentAt":"2026-11-03T09:45:00.000Z"},"createdAt":"2026-11-03T09:45:00.000Z"}"#
            }
            code = Self.failing ? 503 : 200
            reply = #"{"kind":"channel","messageCount":\#(posts.count),"timelineEvents":[],"waitingAnswers":[],"faces":[],"#
                + #""messages":[\#(messages.joined(separator: ","))]}"#
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [self] in
            client?.urlProtocol(self, didReceive: HTTPURLResponse(
                url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!,
                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(reply.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() {}
}

@MainActor
private func eventually(_ what: String, within seconds: Double = 5, _ condition: () -> Bool) async {
    let deadline = ContinuousClock.now + .milliseconds(Int(seconds * 1000))
    while !condition() {
        if ContinuousClock.now > deadline { check(false, what) }
        try? await Task.sleep(for: .milliseconds(10))
    }
}

/// A chat whose preview shows a post made while it was closed opens with that post
/// already there, not after a read that starts when it opens (#5791).
@main
enum ChannelListCatchUpTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        LaunchCache.clear()
        defer { LaunchCache.clear() }
        let store = AgentStore(token: "token", loadsHistory: false)
        await store.loadTeams()
        check(store.selectedTeam?.id == "team", "No workspace was selected")

        // The chat is opened and read, then closed.
        Backend.posts = ["1"]
        await store.loadChannels()
        let row = store.channels.first { $0.sessionId == "chat" }
        guard let row else { check(false, "The chat is not listed"); return }
        let chat = store.channel(for: row)
        store.poll(chat)
        await eventually("The open chat was never read") { chat.posts.count == 1 }
        store.poll(nil)

        // The list reads again with nothing new: the closed chat is not read for it.
        let before = Backend.reads
        await store.loadChannels()
        try? await Task.sleep(for: .milliseconds(200))
        check(Backend.reads == before, "An unchanged list read the chat again")

        // A post lands while the chat is closed; the list's next read shows it.
        Backend.posts = ["1", "2"]
        await store.loadChannels()
        await eventually("The kept chat was not brought up to the post its preview shows", within: 2) { chat.posts.count == 2 }
        check(store.channel(for: row) === chat, "Opening the chat did not reuse the copy read for it")

        // A busy chat on a slow connection: the list shows another post while the chat's read
        // is still on its way. That read is left to finish rather than restarted, so it lands.
        Backend.delay = 0.5
        let busy = Backend.reads
        Backend.posts = ["1", "2", "3"]
        await store.loadChannels()
        try? await Task.sleep(for: .milliseconds(100))
        Backend.posts = ["1", "2", "3", "4"]
        await store.loadChannels()
        await eventually("The busy chat's read never landed") { chat.posts.count >= 3 }
        check(Backend.reads == busy + 1, "A read still on its way was restarted (\(Backend.reads - busy) reads)")
        check(store.channels.first?.messageCount == chat.posts.count, "The list does not show what the read brought")

        // Once it has landed, the list's next change reads the chat again.
        Backend.delay = 0
        Backend.posts = ["1", "2", "3", "4", "5"]
        await store.loadChannels()
        await eventually("A change after the read landed was not read") { chat.posts.count == 5 }

        // The read for the list's next post fails (offline, or the app left the foreground).
        // The chat is still behind its preview, so the list's next read, unchanged, reads it again.
        Backend.failing = true
        let failed = Backend.reads
        Backend.posts = ["1", "2", "3", "4", "5", "6"]
        await store.loadChannels()
        await eventually("The chat was not read for the list's new post") { Backend.reads > failed }
        try? await Task.sleep(for: .milliseconds(200))
        check(chat.posts.count == 5, "A failed read changed the chat")
        check(store.channels.first?.messageCount == 6, "A failed read left the list on the old row")
        // Nor does it hold back a later change that adds no post, such as a new name.
        Backend.title = "Renamed"
        await store.loadChannels()
        await eventually("A chat that cannot be read kept its old name in the list", within: 2) {
            store.channels.first?.title == "Renamed"
        }
        Backend.failing = false
        await store.loadChannels()
        await eventually("A chat behind its preview was left there after a failed read", within: 2) { chat.posts.count == 6 }
        print("Channel list catch-up passed")
    }
}
