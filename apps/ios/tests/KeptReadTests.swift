import Foundation
import ObjectiveC
import Observation

/// Every case runs, so one open chat's failure does not hide the others; the run fails at the end.
nonisolated(unsafe) private var failures: [String] = []

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); failures.append(message) }
}

/// Stand-ins for what the sources under test only name.
final class Analytics {
    static let shared = Analytics()
    func track(_ event: String, teamID: String? = nil, properties: [String: Any] = [:]) {}
}

@Observable final class AuthSession { var user: NuphosUser? }

/// Answers a conversation's read with two messages, one of them added after the copy this
/// device kept, so a transcript built on the kept copy is missing it. A read of an id in
/// `held` waits until it leaves `held`, one in `failing` is a 500. Counts every read, every
/// `POST /agent/chat` and every transcript PUT; a chat POST never answers, so a turn that
/// starts stays streaming.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var reads: [String: Int] = [:]
    nonisolated(unsafe) static var chatPosts = 0
    nonisolated(unsafe) static var transcriptPuts = 0
    nonisolated(unsafe) static var held: Set<String> = []
    nonisolated(unsafe) static var failing: Set<String> = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let parts = url.pathComponents
        if request.httpMethod == "POST" {
            if parts.suffix(2) == ["agent", "chat"] { DispatchQueue.main.sync { Self.chatPosts += 1 } }
            return
        }
        if request.httpMethod == "PUT", parts.last == "transcript" {
            DispatchQueue.main.sync { Self.transcriptPuts += 1 }
            answer(url, 200, "{}")
            return
        }
        var status = 404
        var body = "{}"
        var held = false
        if request.httpMethod == "GET", parts.count >= 2, parts[parts.count - 2] == "conversations", let id = parts.last {
            DispatchQueue.main.sync { Self.reads[id, default: 0] += 1; held = Self.held.contains(id) }
            status = Self.failing.contains(id) ? 500 : 200
            body = status == 500 ? #"{"error":{"message":"Synthetic failure"}}"# : """
            {"sessionId":"\(id)","teamId":"team","title":"\(id)","isOwner":true,"readOnly":false,"messagesFirstIndex":0,
             "messages":[{"id":"m-kept","role":"assistant","parts":[{"type":"text","text":"Kept reply"}]},
                         {"id":"m-elsewhere","role":"user","parts":[{"type":"text","text":"Sent from the laptop"}]}]}
            """
            if held {
                DispatchQueue.global().async { [self] in
                    while DispatchQueue.main.sync(execute: { Self.held.contains(id) }) { usleep(20_000) }
                    answer(url, status, body)
                }
                return
            }
        }
        answer(url, status, body)
    }
    private func answer(_ url: URL, _ status: Int, _ body: String) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                              headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// `SSEClient` builds its session from `URLSessionConfiguration.default`, which
/// `URLProtocol.registerClass` does not reach: put the stub in it.
private extension URLSessionConfiguration {
    @objc class func stubbedDefault() -> URLSessionConfiguration {
        let configuration = stubbedDefault()
        configuration.protocolClasses = [Backend.self]
        return configuration
    }
}

/// A chat showing the read an earlier launch kept does not send on that copy, and
/// does not write it back, until the conversation has been read again (#5645).
@main
enum KeptReadTests {
    /// What this device kept: one message, before the one the laptop sent.
    private static let kept = #"{"sessionId":"kept","teamId":"team","title":"kept","isOwner":true,"readOnly":false,"messagesFirstIndex":0,"messages":[{"id":"m-kept","role":"assistant","parts":[{"type":"text","text":"Kept reply"}]}]}"#

    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        let original = class_getClassMethod(URLSessionConfiguration.self, NSSelectorFromString("defaultSessionConfiguration"))!
        let stubbed = class_getClassMethod(URLSessionConfiguration.self, #selector(URLSessionConfiguration.stubbedDefault))!
        method_exchangeImplementations(original, stubbed)
        LaunchCache.clear()
        defer { LaunchCache.clear() }
        await aChatOnItsKeptReadWaitsForTheReadBeforeSending()
        await aSendOnTheKeptReadIsNotPostedOrWrittenBack()
        await aFailedReadKeepsTheChatFromSendingOnTheKeptCopy()
        await aChatReadInThisLaunchSendsAtOnce()
        if !failures.isEmpty {
            print("\(failures.count) check(s) failed:")
            for f in failures { print("  - \(f)") }
            exit(1)
        }
        print("Kept read passed")
    }

    @MainActor
    private static func conversation(_ id: String) -> AgentConversation {
        let json = #"{"sessionId":"\#(id)","teamId":"team","title":"\#(id)","createdAt":"2026-09-28T12:00:00Z","lastActiveAt":"2026-09-28T12:00:00Z"}"#
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(AgentConversation.self, from: Data(json.utf8))
    }

    @MainActor
    private static func wait(_ what: String, until done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(25)) }
        check(done(), "Timed out waiting for \(what)")
    }

    /// Opens the chat on the copy kept for `id`, with its read held.
    @MainActor
    private static func openOnKeptRead(_ id: String) async -> (ChatSession, AgentStore) {
        LaunchCache.storeChat(Data(kept.replacingOccurrences(of: "kept", with: id).utf8), as: id, token: "token")
        Backend.held = [id]
        let store = AgentStore(token: "token", loadsHistory: false)
        let chat = store.session(for: conversation(id))
        check(chat.loaded && chat.loadError == nil, "A chat read before waited on its read")
        check(chat.messages.map(\.id) == ["m-\(id)"], "A chat read before did not show that read")
        await wait("the held read of \(id) to start") { Backend.reads[id] == 1 }
        return (chat, store)
    }

    /// The composer is closed while the kept copy is on screen, and opens when the read lands.
    @MainActor
    private static func aChatOnItsKeptReadWaitsForTheReadBeforeSending() async {
        let (chat, _) = await openOnKeptRead("waits")
        check(!chat.canSubmit, "A chat showing the copy it kept would send on that copy")
        Backend.held = []
        await wait("the read to replace the kept copy") { chat.messages.map(\.id) == ["m-kept", "m-elsewhere"] }
        check(chat.canSubmit, "A chat read again still would not send")
    }

    /// Nothing reaches the server while the kept copy is on screen: no turn on a
    /// transcript missing the laptop's message, and no PUT putting that copy back.
    @MainActor
    private static func aSendOnTheKeptReadIsNotPostedOrWrittenBack() async {
        let (chat, _) = await openOnKeptRead("sends")
        let posts = Backend.chatPosts
        let puts = Backend.transcriptPuts
        chat.send("Sent while the chat was still being read")
        try? await Task.sleep(for: .milliseconds(400))
        // The write-back the sync after a turn would make, now rather than at the turn's end.
        await chat.syncTranscriptNow()
        check(Backend.chatPosts == posts, "A send on the kept copy started a turn on it")
        check(Backend.transcriptPuts == puts, "A send on the kept copy wrote that copy back over the server's")
        check(chat.messages.map(\.id) == ["m-sends"], "A send on the kept copy was appended to it: \(chat.messages.map(\.id))")
        check(!chat.transportStreaming, "A send on the kept copy started streaming")
        Backend.held = []
        await wait("the read to replace the kept copy") { chat.messages.map(\.id) == ["m-kept", "m-elsewhere"] }
        check(chat.canSubmit, "A chat read again still would not send")
    }

    /// A read that fails leaves the kept copy on screen, as before, and still does not
    /// send on it; the next read that lands opens the composer, so nobody is held for good.
    @MainActor
    private static func aFailedReadKeepsTheChatFromSendingOnTheKeptCopy() async {
        LaunchCache.storeChat(Data(kept.replacingOccurrences(of: "kept", with: "offline").utf8), as: "offline", token: "token")
        Backend.failing = ["offline"]
        let store = AgentStore(token: "token", loadsHistory: false)
        let chat = store.session(for: conversation("offline"))
        await wait("the failing read") { Backend.reads["offline"] == 1 }
        try? await Task.sleep(for: .milliseconds(200))
        check(chat.loadError == nil && chat.messages.map(\.id) == ["m-offline"],
              "A failed read dropped the kept copy instead of keeping it on screen")
        check(!chat.canSubmit, "A chat whose read failed would send on the copy it kept")

        Backend.failing = []
        await chat.revalidate()
        await wait("the read that answered") { chat.messages.map(\.id) == ["m-kept", "m-elsewhere"] }
        check(chat.canSubmit, "A chat read after the failure still would not send")
    }

    /// A chat with no kept copy, or one already read, is unaffected.
    @MainActor
    private static func aChatReadInThisLaunchSendsAtOnce() async {
        let store = AgentStore(token: "token", loadsHistory: false)
        let chat = store.session(for: conversation("fresh"))
        await wait("the chat to load") { chat.loaded }
        check(chat.canSubmit, "A chat read in this launch would not send")
        let reopened = store.session(for: conversation("fresh"))
        check(reopened === chat && reopened.canSubmit, "Reopening a chat read in this launch closed its composer")
    }
}
