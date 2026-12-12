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

/// No server: every request is a 404, so only the launch cache can name pins.
private final class Offline: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1",
                                                               headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// A cold start shows the pinned Bots on the shelf, and leaves them out of the
/// list, before the favorites are read, as Android does (#5763).
@main
enum LaunchPinsTests {
    private static let token = "synthetic-launch-pins"
    private static let team = Team(id: "team-1", name: "Fixture Team", role: "EDITOR")

    private static func bot(_ id: String, minute: Int) -> AgentConversation {
        var row = AgentConversation(
            sessionId: id, teamId: team.id, title: id, messageCount: 2,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            lastActiveAt: Date(timeIntervalSince1970: 1_800_000_000 + Double(minute) * 60)
        )
        row.avatar = "02-leonardo"
        return row
    }

    @MainActor
    static func main() {
        URLProtocol.registerClass(Offline.self)
        LaunchCache.clear()
        defer { LaunchCache.clear() }

        LaunchCache.write(LaunchCache.Agents(
            team: team, conversations: [], accountKey: LaunchCache.accountKey(token), channels: [],
            bots: [bot("bot-echo", minute: 5), bot("bot-docs", minute: 4), bot("bot-atlas", minute: 3), bot("bot-billing", minute: 2)],
            pins: ["bot-billing", "bot-docs"]))
        let store = AgentStore(token: token, loadsHistory: false)

        check(store.pins.map(\.sessionId) == ["bot-billing", "bot-docs"],
              "the pin shelf on a cold start shows \(store.pins.map(\.sessionId)), not the cached pins")
        let listed = store.nestedBots.map(\.conversation.sessionId)
        check(listed == ["bot-echo", "bot-atlas"], "the Bots list on a cold start shows \(listed), pinned Bots included")

        // Another workspace does not keep this one's pins.
        store.select(team: Team(id: "team-2", name: "Other Team", role: "EDITOR"))
        check(store.pins.isEmpty && !store.isPinned(bot("bot-docs", minute: 4)),
              "another workspace still shows the cached pins")

        print("LaunchPinsTests passed")
    }
}
