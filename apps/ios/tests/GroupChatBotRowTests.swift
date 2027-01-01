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

/// A Bot without a 1:1 chat stays in `botsList` and `widgetBots` even when it is
/// in a group chat or a Bot-to-Bot chat (#7359, Refs #7339).
@main
enum GroupChatBotRowTests {
    @MainActor
    static func main() {
        TeamKeys.shared.encrypted = []
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        func decode(_ json: String) -> AgentConversation {
            try! decoder.decode(AgentConversation.self, from: Data(json.utf8))
        }
        let botInGroup = decode(#"{"sessionId":"b-group","title":"Group Bot","avatar":"07-ada","lastActiveAt":"2026-12-10T09:00:00Z"}"#)
        let botInDm = decode(#"{"sessionId":"b-dm","title":"DM Bot","avatar":"05-rembrandt","lastActiveAt":"2026-12-10T09:00:00Z"}"#)
        let botInB2B = decode(#"{"sessionId":"b-b2b","title":"B2B Bot","avatar":"02-leonardo","lastActiveAt":"2026-12-10T09:00:00Z"}"#)
        let dm = decode(#"{"sessionId":"c-dm","kind":"channel","agentSessionIds":["b-dm"],"faces":[{"id":"b-dm","name":"DM Bot","agent":{"avatar":"05-rembrandt"}}],"lastActiveAt":"2026-12-10T09:05:00Z"}"#)
        let group = decode(#"{"sessionId":"c-group","kind":"channel","group":true,"agentSessionIds":["b-group"],"faces":[{"id":"u-ana","name":"Ana"},{"id":"b-group","name":"Group Bot","agent":{"avatar":"07-ada"}}],"lastActiveAt":"2026-12-10T09:06:00Z"}"#)

        let token = "synthetic-group-bot-visibility"
        LaunchCache.clear()
        defer { LaunchCache.clear() }
        LaunchCache.write(LaunchCache.Agents(
            team: Team(id: "team-1", name: "Fixture Team", role: "EDITOR"),
            conversations: [botInGroup, botInDm, botInB2B],
            accountKey: LaunchCache.accountKey(token),
            channels: [dm, group],
            bots: [botInGroup, botInDm, botInB2B],
            pins: []
        ))
        let store = AgentStore(token: token, loadsHistory: false)
        let ids = Set(store.botsList.map(\.sessionId))
        let expected: Set<String> = ["c-dm", "c-group", "b-group", "b-b2b"]
        check(ids == expected, "botsList was \(ids.sorted()), expected \(expected.sorted())")
        let widgetIds = Set(store.widgetBots.map(\.botId))
        let expectedWidget: Set<String> = ["b-dm", "b-group", "b-b2b"]
        check(widgetIds == expectedWidget, "widgetBots had \(widgetIds.sorted()), expected \(expectedWidget.sorted())")

        // The widget has no key, so an end-to-end encrypted team's Bots have no name there.
        check(Set(store.widgetBots.map(\.name)) == ["DM Bot", "Group Bot", "B2B Bot"], "widgetBots were named \(store.widgetBots.map(\.name))")
        TeamKeys.shared.markEncrypted("team-1")
        check(store.widgetBots.map(\.name) == ["Bot", "Bot", "Bot"], "An encrypted team's widgetBots were named \(store.widgetBots.map(\.name))")
        print("GroupChatBotRowTests passed")
    }
}
