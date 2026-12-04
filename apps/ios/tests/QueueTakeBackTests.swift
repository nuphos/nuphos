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

/// A Codex conversation and its session queue. A queue read answers with the
/// queue as it was when the read arrived, `delay` seconds later; a take-back
/// removes the message from the queue and answers `deleteDelay` seconds later.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var queued = ["q1"]
    nonisolated(unsafe) static var delay: TimeInterval = 0
    nonisolated(unsafe) static var deleteDelay: TimeInterval = 0
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let parts = url.pathComponents
        if request.httpMethod == "GET", parts.last == "queue" {
            let (ids, delay) = DispatchQueue.main.sync { (Self.queued, Self.delay) }
            let rows = ids.map {
                #"{"id":"\#($0)","source":"app","senderUserId":"u1","mine":true,"text":"Waiting \#($0)","receivedAt":"2026-12-04T03:00:00.000Z"}"#
            }
            // It lands on the thread that asked, as PreviewTransport's `delayMs` does.
            let loop = CFRunLoopGetCurrent()
            DispatchQueue.global().asyncAfter(deadline: .now() + delay) {
                CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) {
                    self.answer(url, 200, #"{"messages":[\#(rows.joined(separator: ","))]}"#)
                }
                CFRunLoopWakeUp(loop)
            }
            return
        }
        if request.httpMethod == "DELETE", parts.count >= 2, parts[parts.count - 2] == "queue", let id = parts.last {
            let delay = DispatchQueue.main.sync { Self.deleteDelay }
            let loop = CFRunLoopGetCurrent()
            DispatchQueue.global().asyncAfter(deadline: .now() + delay) {
                DispatchQueue.main.sync { Self.queued.removeAll { $0 == id } }
                CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) { self.answer(url, 200, "{}") }
                CFRunLoopWakeUp(loop)
            }
            return
        }
        if request.httpMethod == "GET", parts.count >= 2, parts[parts.count - 2] == "conversations", let id = parts.last {
            answer(url, 200, """
            {"sessionId":"\(id)","teamId":"team","title":"\(id)","isOwner":true,"readOnly":false,"messagesFirstIndex":0,
             "agentRuntime":"codex",
             "messages":[{"id":"u1","role":"user","parts":[{"type":"text","text":"Question"}]},
                         {"id":"a1","role":"assistant","parts":[{"type":"text","text":"Working on it"}]}]}
            """)
            return
        }
        answer(url, 404, "{}")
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

/// A message taken back off the queue stays gone, even when a queue read that
/// started before the take-back answers after it.
@main
enum QueueTakeBackTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        LaunchCache.clear()

        let session = ChatSession(token: "test-token", teamId: "team", sessionId: "queued")
        await session.load()
        Backend.queued = ["q1"]
        Backend.delay = 0
        await session.refreshQueue()
        check(session.serverQueued.map(\.id) == ["q1"], "the waiting message is not shown: \(session.serverQueued.map(\.id))")

        // A read is in flight, and has seen q1 still waiting, when q1 is taken back.
        Backend.delay = 1
        let read = Task { await session.refreshQueue() }
        try? await Task.sleep(for: .milliseconds(300))
        let tookBack = await session.unqueue("q1")
        check(tookBack, "the take-back did not succeed")
        check(session.serverQueued.isEmpty, "the taken-back message is still shown right after the take-back")
        await read.value
        check(session.serverQueued.isEmpty,
              "a queue read that started before the take-back put it back: \(session.serverQueued.map(\.id))")

        // The take-back is in flight, and the server has not applied it yet,
        // when a queue read starts and answers.
        Backend.delay = 0
        Backend.queued = ["q3"]
        await session.refreshQueue()
        check(session.serverQueued.map(\.id) == ["q3"], "the next waiting message is not shown: \(session.serverQueued.map(\.id))")
        Backend.deleteDelay = 1
        let slowTakeBack = Task { await session.unqueue("q3") }
        try? await Task.sleep(for: .milliseconds(300))
        await session.refreshQueue()
        check(session.serverQueued.isEmpty,
              "a queue read answered while the take-back was in flight put it back: \(session.serverQueued.map(\.id))")
        let slowTookBack = await slowTakeBack.value
        check(slowTookBack, "the slow take-back did not succeed")
        check(session.serverQueued.isEmpty, "the taken-back message is shown after the slow take-back: \(session.serverQueued.map(\.id))")

        // A read starts while the take-back is in flight and answers after it.
        Backend.queued = ["q4"]
        await session.refreshQueue()
        Backend.delay = 1
        let takeBack = Task { await session.unqueue("q4") }
        try? await Task.sleep(for: .milliseconds(300))
        let lateRead = Task { await session.refreshQueue() }
        let tookBackQ4 = await takeBack.value
        check(tookBackQ4, "the take-back of q4 did not succeed")
        await lateRead.value
        check(session.serverQueued.isEmpty,
              "a queue read that started while the take-back was in flight put it back: \(session.serverQueued.map(\.id))")
        Backend.deleteDelay = 0

        // A read that starts after the take-back still shows the queue as it is.
        Backend.delay = 0
        Backend.queued = ["q2"]
        await session.refreshQueue()
        check(session.serverQueued.map(\.id) == ["q2"], "a later read was not shown: \(session.serverQueued.map(\.id))")

        LaunchCache.clear()
        print("QueueTakeBackTests passed")
    }
}
