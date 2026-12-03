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
/// Counts the chat's reads. It has no change stream; everything else is a 404.
private final class Backend: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var _posts: [String] = []
    nonisolated(unsafe) private static var _reads = 0
    static var posts: [String] {
        get { lock.withLock { _posts } }
        set { lock.withLock { _posts = newValue } }
    }
    static var reads: Int { lock.withLock { _reads } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let posts = Self.posts
        var code = 404
        var reply = "{}"
        if url.path.hasSuffix("/teams") {
            code = 200
            reply = #"{"teams":[{"id":"team","name":"Team"}]}"#
        } else if url.path.hasSuffix("/agent/conversations") {
            let chats = query.contains { $0.name == "kind" && $0.value == "channel" } && query.contains { $0.name == "scope" && $0.value == "mine" }
            let row = #"{"sessionId":"chat","teamId":"team","title":"Chat","kind":"channel","messageCount":\#(posts.count),"#
                + #""createdAt":"2026-11-03T09:00:00Z","lastActiveAt":"2026-11-03T09:45:00Z"}"#
            code = 200
            reply = #"{"conversations":[\#(chats ? row : "")],"nextCursor":null,"hasMore":false}"#
        } else if url.path.hasSuffix("/agents") {
            code = 200
            reply = #"{"agents":[]}"#
        } else if url.path.hasSuffix("/conversations/chat") {
            Self.lock.withLock { Self._reads += 1 }
            let messages = posts.map { id in
                #"{"id":"\#(id)","role":"user","parts":[{"type":"text","text":"Post \#(id)"}],"#
                    + #""metadata":{"version":1,"sender":{"type":"user","id":"them","displayName":"Diana Prince"},"#
                    + #""sentAt":"2026-11-03T09:45:00.000Z"},"createdAt":"2026-11-03T09:45:00.000Z"}"#
            }
            code = 200
            reply = #"{"kind":"channel","messageCount":\#(posts.count),"timelineEvents":[],"waitingAnswers":[],"faces":[],"#
                + #""messages":[\#(messages.joined(separator: ","))]}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!,
            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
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
        print("Channel list catch-up passed")
    }
}
