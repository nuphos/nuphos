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

/// Lists `teams` and answers team A's conversation listings, with a 403 once `refused`, as
/// the backend answers someone who is no longer a member. Counts the team list's reads and
/// every request that names team A. Everything else is a 404. The counters sit behind a
/// lock: URLSession may call `startLoading` on the main thread.
private final class Backend: URLProtocol, @unchecked Sendable {
    static let lock = NSLock()
    nonisolated(unsafe) static var teams = [teamA, teamB]
    nonisolated(unsafe) static var refused = false
    nonisolated(unsafe) static var teamReads = 0
    nonisolated(unsafe) static var teamAReads = 0
    static func snapshot() -> (teamReads: Int, teamAReads: Int) {
        lock.withLock { (teamReads, teamAReads) }
    }
    static func set(teams: [String], refused: Bool) {
        lock.withLock {
            self.teams = teams
            self.refused = refused
        }
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        var status = 404
        var body = "{}"
        Self.lock.withLock {
            if url.absoluteString.contains("team-a") { Self.teamAReads += 1 }
            if request.httpMethod == "GET", url.path.hasSuffix("/teams") {
                Self.teamReads += 1
                status = 200
                body = #"{"teams":[\#(Self.teams.joined(separator: ","))]}"#
            } else if request.httpMethod == "GET", url.path.hasSuffix("/agent/conversations") {
                if Self.refused && url.query?.contains("teamId=team-a") == true {
                    status = 403
                    body = #"{"error":{"code":"forbidden","message":"You are not a member of this team"}}"#
                } else {
                    status = 200
                    body = #"{"conversations":[],"nextCursor":null,"hasMore":false}"#
                }
            }
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                                               headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private let teamA = #"{"id":"team-a","name":"Team A"}"#
private let teamB = #"{"id":"team-b","name":"Team B"}"#
private let teamAChanged = #"{"id":"team-a","name":"Team A","encryption":{"state":"enabling"}}"#
private let keptChat = Data(#"{"messages":[]}"#.utf8)
private let attachment = TransferFiles.defaultRoot.appending(path: "file-1/report.pdf")
private func hasAttachment() -> Bool { FileManager.default.fileExists(atPath: attachment.path) }

/// A fresh account key per store, so no launch cache or remembered team picks for it:
/// the store opens on the first team listed, team A, and polls it.
@MainActor
private func makeStore() async -> AgentStore {
    Backend.set(teams: [teamA, teamB], refused: false)
    let store = AgentStore(token: "token-\(UUID().uuidString)", loadsHistory: true)
    await store.loadTeams()
    check(store.selectedTeam?.id == "team-a", "The store did not open on team A")
    LaunchCache.storeChat(keptChat, as: "chat-1", team: "team-a", token: store.token)
    try? FileManager.default.createDirectory(at: attachment.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? keptChat.write(to: attachment)
    store.startPolling()
    return store
}

/// Removed from the open team, every read of it is refused. The list's poll is the read
/// that runs whatever page is open, so its refusal reads the teams again: the store moves
/// to a team it still has and the removed team's reads stop. A refusal from a team that is
/// still listed reads the teams again at most every 30 s.
@main
enum RemovedTeamTests {
    @MainActor
    static func main() async {
        TeamKeys.shared.encrypted = []
        URLProtocol.registerClass(Backend.self)

        do {
            let store = await makeStore()
            let start = Backend.snapshot()
            Backend.set(teams: [teamB], refused: true)
            for _ in 0..<400 where store.selectedTeam?.id != "team-b" { try? await Task.sleep(for: .milliseconds(25)) }
            check(store.selectedTeam?.id == "team-b", "The store stayed on a team that removed this account")
            // Let the poll that saw the refusal finish the reads it had started.
            try? await Task.sleep(for: .milliseconds(1000))
            let left = Backend.snapshot()
            try? await Task.sleep(for: .milliseconds(7000))
            let after = Backend.snapshot()
            check(after.teamAReads == left.teamAReads, "The store kept reading the removed team (\(after.teamAReads - left.teamAReads) more reads)")
            check(!LaunchCache.hasChat("chat-1", token: store.token), "The kept chats stayed after a team left the list")
            check(!hasAttachment(), "A downloaded attachment stayed after a team left the list")
            check(after.teamReads == start.teamReads + 1, "The teams were read \(after.teamReads - start.teamReads) times, not once")
        }

        do {
            let store = await makeStore()
            let start = Backend.snapshot()
            Backend.set(teams: [teamA, teamB], refused: true)
            try? await Task.sleep(for: .milliseconds(8000))
            check(store.selectedTeam?.id == "team-a", "The store left a team it is still in")
            check(Backend.snapshot().teamReads == start.teamReads + 1,
                  "A refusal from a listed team read the teams \(Backend.snapshot().teamReads - start.teamReads) times in 8 s")
            check(LaunchCache.hasChat("chat-1", token: store.token), "The kept chats went while every team was still listed")
            check(hasAttachment(), "A downloaded attachment went while every team was still listed")

            Backend.set(teams: [teamAChanged, teamB], refused: false)
            await store.loadTeams()
            check(!LaunchCache.hasChat("chat-1", token: store.token), "The kept chats stayed after the team list changed")

            // A new launch reads a chat before the teams, and knows only what is on the device.
            TeamKeys.shared.encrypted = []
            let next = AgentStore(token: store.token, loadsHistory: false)
            LaunchCache.storeChat(keptChat, as: "chat-1", team: "team-a", token: store.token)
            LaunchCache.storeChat(keptChat, as: "chat-2", team: "team-b", token: store.token)
            await next.loadTeams()
            check(!LaunchCache.hasChat("chat-1", token: store.token), "A chat read before the team list stayed after it")
            check(LaunchCache.hasChat("chat-2", token: store.token), "The same team list dropped a kept chat")
        }
        print("Removed team passed")
    }
}
