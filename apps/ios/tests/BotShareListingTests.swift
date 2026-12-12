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

/// Two workspaces: "team" has the Bot "bot-1", "other" has no Bots. A search lists no Bots.
/// Everything else is an empty list or a 404.
private final class Backend: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
        var code = 404
        var reply = "{}"
        if url.path.hasSuffix("/teams") {
            code = 200
            reply = #"{"teams":[{"id":"team","name":"Team"},{"id":"other","name":"Other"}]}"#
        } else if url.path.hasSuffix("/agent/conversations") {
            let bot = #"{"sessionId":"bot-1","teamId":"team","title":"Dot","avatar":"fox","#
                + #""createdAt":"2026-11-03T09:00:00Z","lastActiveAt":"2026-11-03T09:45:00Z"}"#
            let lists = value("bots") == "true" && value("teamId") == "team" && value("search") == nil
            code = 200
            reply = #"{"conversations":[\#(lists ? bot : "")],"nextCursor":null,"hasMore":false}"#
        } else if url.path.hasSuffix("/agents") {
            code = 200
            reply = #"{"agents":[]}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!,
            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// The share sheet suggests only the selected workspace's Bots: each full listing of its Bots
/// forgets the suggestions of every Bot it no longer has, as does a workspace switch (#5840).
@main
enum BotShareListingTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(Backend.self)
        LaunchCache.clear()
        defer { LaunchCache.clear() }
        let suite = "BotShareListingTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        BotShareSuggestions.defaults = defaults
        var deleted: [String] = []
        BotShareSuggestions.delete = { deleted += $0 }
        BotShareSuggestions.remember("bot-1")
        BotShareSuggestions.remember("bot-deleted")

        let store = AgentStore(token: "token", loadsHistory: false)
        await store.loadTeams()
        guard let team = store.teams.first(where: { $0.id == "team" }),
              let other = store.teams.first(where: { $0.id == "other" }) else { check(false, "The workspaces are not listed"); return }
        if store.selectedTeam != team { store.select(team: team) }
        await store.loadChannels()
        check(store.bots.map(\.sessionId) == ["bot-1"], "Listed Bots: \(store.bots.map(\.sessionId))")
        check(deleted == ["bot-deleted"], "The listing forgot \(deleted)")
        check(BotShareSuggestions.suggested == ["bot-1"], "Still suggested: \(BotShareSuggestions.suggested.sorted())")

        // A search lists only some Bots: it forgets nothing.
        deleted = []
        store.search = "zzz"
        await store.loadChannels()
        check(deleted.isEmpty, "A search forgot \(deleted)")
        store.search = ""

        // Another workspace has none of this one's Bots.
        store.select(team: other)
        await store.loadChannels()
        check(deleted == ["bot-1"], "Switching workspace forgot \(deleted)")
        check(BotShareSuggestions.suggested.isEmpty, "Still suggested after the switch: \(BotShareSuggestions.suggested.sorted())")
        print("Bot share listing passed")
    }
}
