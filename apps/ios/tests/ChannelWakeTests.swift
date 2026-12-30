import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// A backend whose computer status answers as `Self.status` says. Records what was asked, with
/// each post's body; every other request gets an empty chat or an empty 200.
private final class WakeBackend: URLProtocol, @unchecked Sendable {
    enum Status { case online, offline, runtimeOffline, broken }
    struct Seen { let method: String; let path: String; let query: String; let body: [String: Any] }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var _status = Status.offline
    nonisolated(unsafe) private static var _seen: [Seen] = []
    static var status: Status {
        get { lock.withLock { _status } }
        set { lock.withLock { _status = newValue } }
    }
    nonisolated(unsafe) private static var _failsPosts = false
    static var failsPosts: Bool {
        get { lock.withLock { _failsPosts } }
        set { lock.withLock { _failsPosts = newValue } }
    }
    static var seen: [Seen] { lock.withLock { _seen } }
    static func reset(_ status: Status) { lock.withLock { _status = status; _seen = [] } }

    static var statusReads: [Seen] { seen.filter { $0.path.hasSuffix("/agent-runtimes/rt-box/status") } }
    static var posts: [Seen] { seen.filter { $0.method == "POST" && $0.path.hasSuffix("/channel-messages") } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            stream.close()
        }
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let path = url.path
        Self.lock.withLock {
            Self._seen.append(Seen(method: request.httpMethod ?? "GET", path: path, query: url.query ?? "", body: body))
        }
        var code = 200
        var reply = "{}"
        if path.hasSuffix("/status") {
            switch Self.status {
            case .online: reply = #"{"online":true}"#
            case .offline: reply = #"{"online":false}"#
            case .runtimeOffline: code = 409; reply = #"{"error":{"code":"runtime_offline","message":"offline"}}"#
            case .broken: code = 500; reply = #"{"error":{"code":"internal","message":"Wake failed"}}"#
            }
        } else if path.hasSuffix("/channel-messages"), Self.failsPosts {
            code = 500; reply = #"{"error":{"code":"internal","message":"Not sent"}}"#
        } else if path.hasSuffix("/agents") {
            reply = #"{"agents":[]}"#
        } else if path.hasSuffix("/conversations/chat") {
            reply = #"{"kind":"channel","messageCount":0,"timelineEvents":[],"waitingAnswers":[],"faces":[],"messages":[]}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!,
            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Waits, without a fixed sleep, until `condition` holds; fails after `seconds`.
@MainActor
private func eventually(_ what: String, within seconds: Double = 5, _ condition: () -> Bool) async {
    let deadline = ContinuousClock.now + .milliseconds(Int(seconds * 1000))
    while !condition() {
        if ContinuousClock.now > deadline { check(false, what) }
        try? await Task.sleep(for: .milliseconds(10))
    }
}

/// Lets any request already made land, so a test can say none followed.
@MainActor
private func settle() async { try? await Task.sleep(for: .milliseconds(200)) }

@MainActor
private func newChat() -> ChannelSession {
    let chat = ChannelSession(token: "token", teamId: "team", channelId: "chat", title: "Chat")
    chat.viewerId = "me"
    return chat
}

private let box = ChannelSession.BoxWake(runtimeId: "rt-box")

/// A post to a Bot whose paused computer must start first (#4780): the post shows at once, the
/// computer is woken, and the post goes out only once the computer is up. When it does not come
/// up, Retry wakes it again and sends the same post.
@main
enum ChannelWakeTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(WakeBackend.self)
        // About 90 s in the app; a few milliseconds here.
        ChannelSession.wakeCheckInterval = .milliseconds(20)
        ChannelSession.wakeChecks = 3

        await postsAtOnceWhenTheComputerIsAlreadyUp()
        await waitsForTheComputerThenPostsOnce()
        await aRuntimeStillOfflineKeepsWaiting()
        await givesUpThenRetrySendsTheSamePost()
        await aFailedWakeStopsAtOnceAndRetryRecovers()
        await retryDoesNothingWhileWakingOrWithNothingWaiting()
        await anOrdinaryPostDoesNotWake()
        await aPostCarriesThePeopleItMentions()
        print("Channel wake passed")
    }

    /// Online on the first ask: woken with `wake=1`, then posted under the id it showed with.
    @MainActor
    static func postsAtOnceWhenTheComputerIsAlreadyUp() async {
        WakeBackend.reset(.online)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "  Hello  ", attachments: []), waking: box)
        guard let shown = chat.sending.first else { return check(false, "The post does not show while the computer wakes") }
        check(shown.text == "Hello" && chat.sending.count == 1, "The waiting post shows as \(chat.sending.map(\.text))")
        check(chat.wakingPostId == shown.id && !chat.wakeFailed, "The chat does not say its computer is starting")
        await eventually("The post never went out once the computer was up") { WakeBackend.posts.count == 1 }
        await eventually("The chat still says its computer is starting") { chat.wakingPostId == nil }
        let reads = WakeBackend.statusReads
        check(reads.first?.query == "wake=1", "The computer was not woken first: \(reads.map(\.query))")
        check(reads.count == 1, "An online computer was asked \(reads.count) times")
        let post = WakeBackend.posts[0]
        check(post.body["id"] as? String == shown.id && post.body["text"] as? String == "Hello",
              "The post went out as \(post.body), not as it showed")
        check(!chat.wakeFailed, "A post that went out says the wake failed")
    }

    /// Offline at first: polled without `wake`, a second post meanwhile is refused, and the first
    /// goes out once, after the computer is up.
    @MainActor
    static func waitsForTheComputerThenPostsOnce() async {
        WakeBackend.reset(.offline)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "First", attachments: []), waking: box)
        await eventually("The waking computer was never asked again") { WakeBackend.statusReads.count >= 2 }
        check(WakeBackend.statusReads.dropFirst().allSatisfy { $0.query.isEmpty }, "Polls wake the computer again: \(WakeBackend.statusReads.map(\.query))")
        check(WakeBackend.posts.isEmpty, "The post went out before the computer was up")
        chat.send(ComposerSubmission(text: "Second", attachments: []), waking: box)
        chat.send(ComposerSubmission(text: "Third", attachments: []))
        check(chat.sending.map(\.text) == ["First"], "A post was taken while another waits on the computer: \(chat.sending.map(\.text))")
        WakeBackend.status = .online
        await eventually("The post never went out once the computer came up") { WakeBackend.posts.count == 1 }
        await settle()
        check(WakeBackend.posts.count == 1 && WakeBackend.posts[0].body["text"] as? String == "First",
              "Waking sent \(WakeBackend.posts.map { $0.body["text"] ?? "?" })")
        check(chat.wakingPostId == nil && !chat.wakeFailed, "The chat is not back to normal after the post went out")
    }

    /// `runtime_offline` on the wake is a computer still coming up, not a failure.
    @MainActor
    static func aRuntimeStillOfflineKeepsWaiting() async {
        WakeBackend.reset(.runtimeOffline)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "Hi", attachments: []), waking: box)
        await eventually("A runtime_offline wake was not followed by a poll") { WakeBackend.statusReads.count >= 2 }
        check(!chat.wakeFailed, "A runtime_offline wake failed at once")
        WakeBackend.status = .online
        await eventually("The post never went out after runtime_offline") { WakeBackend.posts.count == 1 }
    }

    /// Never up: after the last check the wake fails and the post waits, unsent. Retry wakes it
    /// again and sends that same post, under the same id.
    @MainActor
    static func givesUpThenRetrySendsTheSamePost() async {
        WakeBackend.reset(.offline)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "Still there?", attachments: []), waking: box)
        let id = chat.sending.first?.id
        await eventually("The wake never gave up") { chat.wakeFailed }
        check(chat.wakingPostId == nil, "A failed wake still says the computer is starting")
        check(WakeBackend.statusReads.count == 1 + ChannelSession.wakeChecks,
              "A wake asked \(WakeBackend.statusReads.count) times, not once and then \(ChannelSession.wakeChecks) checks")
        check(WakeBackend.posts.isEmpty, "A post went out though the computer never came up")
        check(chat.sending.map(\.id) == [id].compactMap { $0 }, "The unsent post did not stay in the chat")

        WakeBackend.status = .online
        chat.retryBoxWake()
        check(!chat.wakeFailed && chat.wakingPostId == id, "Retry does not clear the failure and start the computer")
        await eventually("Retry never sent the post") { WakeBackend.posts.count == 1 }
        check(WakeBackend.statusReads.last?.query == "wake=1", "Retry did not wake the computer again")
        check(WakeBackend.posts[0].body["id"] as? String == id && WakeBackend.posts[0].body["text"] as? String == "Still there?",
              "Retry sent \(WakeBackend.posts[0].body), not the waiting post")
        await eventually("The chat still says its computer is starting after Retry") { chat.wakingPostId == nil }
        check(!chat.wakeFailed, "Retry that sent the post still says the wake failed")
    }

    /// The wake itself failing (not `runtime_offline`) fails at once, with no polls; Retry recovers.
    @MainActor
    static func aFailedWakeStopsAtOnceAndRetryRecovers() async {
        WakeBackend.reset(.broken)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "Wake up", attachments: []), waking: box)
        await eventually("A failed wake was not reported") { chat.wakeFailed }
        await settle()
        check(WakeBackend.statusReads.count == 1, "A failed wake went on polling: \(WakeBackend.statusReads.count) reads")
        check(WakeBackend.posts.isEmpty, "A post went out though its computer could not be woken")
        WakeBackend.status = .online
        chat.retryBoxWake()
        await eventually("Retry after a failed wake never sent the post") { WakeBackend.posts.count == 1 }
        check(!chat.wakeFailed, "Retry that sent the post still says the wake failed")
    }

    /// A second Retry while one is under way, or a Retry with nothing waiting, asks nothing.
    @MainActor
    static func retryDoesNothingWhileWakingOrWithNothingWaiting() async {
        await settle()
        WakeBackend.reset(.online)
        let idle = newChat()
        idle.retryBoxWake()
        await settle()
        check(WakeBackend.seen.isEmpty && idle.wakingPostId == nil, "Retry with no waiting post asked \(WakeBackend.seen.map(\.path))")

        WakeBackend.reset(.online)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "Once", attachments: []), waking: box)
        chat.retryBoxWake()
        chat.retryBoxWake()
        await eventually("The post never went out") { WakeBackend.posts.count == 1 }
        await settle()
        check(WakeBackend.statusReads.count == 1, "Retries during a wake asked \(WakeBackend.statusReads.count) times")
        check(WakeBackend.posts.count == 1, "Retries during a wake sent the post \(WakeBackend.posts.count) times")
    }

    /// Without a computer to wake, a post goes straight out and nothing is woken.
    @MainActor
    static func anOrdinaryPostDoesNotWake() async {
        WakeBackend.reset(.offline)
        let chat = newChat()
        chat.send(ComposerSubmission(text: "Plain", attachments: []))
        check(chat.wakingPostId == nil, "An ordinary post says a computer is starting")
        await eventually("An ordinary post never went out") { WakeBackend.posts.count == 1 }
        check(WakeBackend.statusReads.isEmpty, "An ordinary post woke a computer")
    }

    /// The people picked with `@` go as their ids, straight away or after a wake, and come back with a
    /// post that was not sent (#8656). A post that mentions no one says nothing of it.
    @MainActor
    static func aPostCarriesThePeopleItMentions() async {
        let riley = ComposerMention(id: "riley", name: "Riley Chen")
        for wake in [nil, box] {
            WakeBackend.reset(.online)
            newChat().send(ComposerSubmission(text: "@Riley Chen hi", attachments: [], mentions: [riley]), waking: wake)
            await eventually("The post never went out") { WakeBackend.posts.count == 1 }
            check(WakeBackend.posts[0].body["mentions"] as? [String] == ["riley"], "The post went out as \(WakeBackend.posts[0].body)")
        }
        WakeBackend.reset(.online)
        newChat().send(ComposerSubmission(text: "hi", attachments: []))
        await eventually("The post never went out") { WakeBackend.posts.count == 1 }
        check(WakeBackend.posts[0].body["mentions"] == nil, "A post that mentions no one went out as \(WakeBackend.posts[0].body)")

        WakeBackend.reset(.online)
        WakeBackend.failsPosts = true
        let chat = newChat()
        chat.send(ComposerSubmission(text: "@Riley Chen hi", attachments: [], mentions: [riley]))
        await eventually("A failed post did not come back") { chat.unsent != nil }
        check(chat.unsent?.mentions == [riley], "A failed post came back without who it mentions")
        WakeBackend.failsPosts = false
    }
}
