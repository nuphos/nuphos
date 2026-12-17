import Foundation
import ObjectiveC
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

/// Holds reads for ids in `held` (never answering, so only task cancellation ends them),
/// answers ids in `failing` with 500, and answers all other conversation reads with an
/// owner Bot detail carrying team-wide access.
private final class Backend: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var held: Set<String> = []
    nonisolated(unsafe) static var failing: Set<String> = []
    nonisolated(unsafe) static var denied: Set<String> = []
    nonisolated(unsafe) static var reads: [String: Int] = [:]

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let parts = url.pathComponents
        if request.httpMethod == "GET", parts.count >= 2, parts[parts.count - 2] == "conversations", let id = parts.last {
            let isHeld = DispatchQueue.main.sync { () -> Bool in
                Self.reads[id, default: 0] += 1
                return Self.held.contains(id)
            }
            if isHeld { return }
            let fails = DispatchQueue.main.sync { Self.failing.contains(id) }
            let isDenied = DispatchQueue.main.sync { Self.denied.contains(id) }
            if isDenied {
                answer(url, 404, #"{"error":{"message":"Conversation not found"}}"#)
            } else if fails {
                answer(url, 500, #"{"error":{"message":"Synthetic failure"}}"#)
            } else {
                answer(url, 200, """
                {"sessionId":"\(id)","teamId":"team","title":"Release notes","avatar":"02-leonardo",
                 "isOwner":true,"canManage":true,"readOnly":false,"messagesFirstIndex":0,
                 "credentialAccess":{"allCredentials":true,"allDevices":true},
                 "messages":[{"id":"m-\(id)","role":"assistant","parts":[{"type":"text","text":"Ready."}]}]}
                """)
            }
            return
        }
        if request.httpMethod == "GET", parts.last == "bypass" {
            answer(url, 200, #"{"bypass":false}"#)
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

private extension URLSessionConfiguration {
    @objc class func stubbedDefault() -> URLSessionConfiguration {
        let configuration = stubbedDefault()
        configuration.protocolClasses = [Backend.self]
        return configuration
    }
}

/// A cancelled `ChatSession.load()` must not freeze the session as a failed empty shell,
/// and a real load failure must clear `loadError` once a retry succeeds.
@main
enum CancelledChatLoadTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        let original = class_getClassMethod(URLSessionConfiguration.self, NSSelectorFromString("defaultSessionConfiguration"))!
        let stubbed = class_getClassMethod(URLSessionConfiguration.self, #selector(URLSessionConfiguration.stubbedDefault))!
        method_exchangeImplementations(original, stubbed)
        LaunchCache.clear()
        defer { LaunchCache.clear() }
        await aCancelledLoadLeavesTheSessionUnloaded()
        await aFailedLoadRecoversOnRetry()
        await aNotFoundLoadMarksSessionDenied()
        await aCancelledRereadKeepsLoadedState()
        await storeSessionLoadCompletesWithoutViewLoad()
        print("Cancelled chat loads passed")
    }

    @MainActor
    private static func botConversation(_ id: String) -> AgentConversation {
        let json = #"{"sessionId":"\#(id)","teamId":"team","title":"Release notes","avatar":"02-leonardo","createdAt":"2026-09-28T12:00:00Z","lastActiveAt":"2026-09-28T12:00:00Z"}"#
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(AgentConversation.self, from: Data(json.utf8))
    }

    @MainActor
    private static func wait(_ what: String, until done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(25)) }
        check(done(), "Timed out waiting for \(what)")
    }

    /// Cancelling the first load must leave `loaded == false` and `loadError == nil`
    /// so a later load adopts ownership and access instead of leaving an empty shell.
    @MainActor
    private static func aCancelledLoadLeavesTheSessionUnloaded() async {
        Backend.held = ["bot-cancel"]
        let chat = ChatSession(token: "token", teamId: "team", sessionId: "bot-cancel", title: "Release notes", isBot: true)
        let read = Task { await chat.load() }
        try? await Task.sleep(for: .milliseconds(250))
        read.cancel()
        await read.value
        check(chat.loadError == nil, "A cancelled load recorded loadError=\"\(chat.loadError ?? "")\"")
        check(!chat.loaded, "A cancelled load marked the session loaded as an empty shell")
        check(!chat.canManage, "An unloaded session should not claim manage access yet")

        Backend.held = []
        await chat.load()
        check(chat.loaded, "The retry after cancellation did not mark the session loaded")
        check(chat.loadError == nil, "The retry after cancellation kept loadError=\"\(chat.loadError ?? "")\"")
        check(chat.isOwner && chat.canManage && chat.ownsChat, "The retry did not adopt owner permissions")
        check(chat.credentialAccess?.allCredentials == true && chat.credentialAccess?.allDevices == true,
              "The retry did not adopt credentialAccess")
    }

    /// A real failure sets `loadError`, and a subsequent `load()` that succeeds clears it.
    @MainActor
    private static func aFailedLoadRecoversOnRetry() async {
        Backend.failing = ["bot-retry"]
        let chat = ChatSession(token: "token", teamId: "team", sessionId: "bot-retry", title: "Release notes", isBot: true)
        await chat.load()
        check(chat.loaded, "A failed load left the session loading")
        check(chat.loadError == "Synthetic failure", "Expected Synthetic failure, got \(chat.loadError ?? "nil")")
        check(!chat.loadDenied, "A transient 500 should not mark the session denied")
        check(!chat.canManage, "A failed load should not grant manage access")
        check(chat.credentialAccess == nil, "A failed load should not invent credentialAccess")

        Backend.failing = []
        await chat.load()
        check(chat.loaded, "Retry did not stay loaded")
        check(chat.loadError == nil && !chat.loadDenied, "Successful retry left stale loadError=\"\(chat.loadError ?? "")\"")
        check(chat.isOwner && chat.canManage && chat.ownsChat, "Successful retry did not restore owner permissions")
        check(chat.credentialAccess?.allCredentials == true && chat.credentialAccess?.allDevices == true,
              "Successful retry did not restore credentialAccess")
    }

    /// A 404 ("Conversation not found") marks the session denied so UI hides Access instead of retrying forever.
    @MainActor
    private static func aNotFoundLoadMarksSessionDenied() async {
        Backend.denied = ["bot-unshared"]
        let chat = ChatSession(token: "token", teamId: "team", sessionId: "bot-unshared", title: "Release notes", isBot: true)
        await chat.load()
        Backend.denied = []
        check(chat.loaded, "A 404 load left the session loading")
        check(chat.loadDenied, "A 404 load did not mark loadDenied")
        check(chat.loadError == "Conversation not found", "Expected Conversation not found, got \(chat.loadError ?? "nil")")
        check(!chat.canManage && !chat.ownsChat, "A 404 load should not grant manage or owner access")
    }

    /// Cancelling a reread on an already-loaded session preserves its permissions and transcript.
    @MainActor
    private static func aCancelledRereadKeepsLoadedState() async {
        let chat = ChatSession(token: "token", teamId: "team", sessionId: "bot-reread", title: "Release notes", isBot: true)
        await chat.load()
        check(chat.loaded && chat.loadError == nil && chat.canManage, "Initial load failed")

        Backend.held = ["bot-reread"]
        let reread = Task { await chat.revalidate() }
        try? await Task.sleep(for: .milliseconds(250))
        reread.cancel()
        await reread.value
        Backend.held = []

        check(chat.loaded && chat.loadError == nil, "Cancelled reread corrupted loaded/loadError")
        check(chat.isOwner && chat.canManage && chat.credentialAccess?.allCredentials == true,
              "Cancelled reread lost owner permissions")
    }

    /// `AgentStore.session(for:)` starts its own unstructured load without any view `.task`.
    @MainActor
    private static func storeSessionLoadCompletesWithoutViewLoad() async {
        let store = AgentStore(token: "token", loadsHistory: false)
        let session = store.session(for: botConversation("bot-store"))
        await wait("store session to load") { session.loaded }
        check(session.loadError == nil, "Store session failed: \(session.loadError ?? "")")
        check(session.isOwner && session.canManage && session.ownsChat, "Store session missed owner permissions")
        check(session.credentialAccess?.allCredentials == true && session.credentialAccess?.allDevices == true,
              "Store session missed credentialAccess")
    }
}
