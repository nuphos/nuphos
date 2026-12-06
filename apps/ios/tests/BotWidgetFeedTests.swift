import Foundation

@main
enum BotWidgetFeedTests {
    static func main() {
        func rows(_ json: String) -> [BotWidgetFeed.Row] {
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            return try! decoder.decode([BotWidgetFeed.Row].self, from: Data(json.utf8))
        }
        // Ada has a 1:1 chat with one unread reply; Ben only a Bot row, mid-turn; Cy's thread asks a question.
        let channels = rows("""
        [{"sessionId":"chat-ada","teamId":"t","title":"","kind":"channel","faces":[{"id":"ada","agent":{"avatar":"05-rembrandt"}}],
          "lastActiveAt":"2026-12-06T07:00:00Z","lastMessage":{"text":"**Done** with it\\n\\nmore"},"activitySeq":4,"readSeq":3}]
        """)
        let bots = rows("""
        [{"sessionId":"ada","title":"Ada","avatar":"05-rembrandt","lastActiveAt":"2026-12-06T06:00:00Z"},
         {"sessionId":"ben","title":"Ben","avatar":"06-x","lastActiveAt":"2026-12-06T06:30:00Z","activeRun":{"streamId":"s"}},
         {"sessionId":"cy","title":"Cy","avatar":"07-y","lastActiveAt":"2026-12-06T05:00:00Z"}]
        """)
        let asking = rows(#"[{"sessionId":"thread-1","parentSessionId":"cy","inputRequests":[{"category":"approval"}]}]"#)

        let result = BotWidgetFeed.bots(team: "t", channels: channels, bots: bots, asking: asking)
        precondition(result.map(\.name) == ["Ada", "Ben", "Cy"], "\(result.map(\.name))")
        precondition(result[0].sessionId == "chat-ada" && result[0].botId == "ada" && result[0].state == .unread)
        precondition(result[0].lastMessage == "Done with it")
        precondition(result[1].sessionId == "ben" && result[1].state == .running)
        precondition(result[2].state == .waiting, "a question on a dispatched thread waits on the Bot")

        // A read receipt that caught up clears unread.
        let read = rows(#"[{"sessionId":"c","kind":"channel","faces":[{"id":"ada","agent":{"avatar":"a"}}],"activitySeq":3,"readSeq":3}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: read, bots: bots, asking: []).first { $0.sessionId == "c" }?.state == .read)
        // A group chat is never a Bot's chat.
        let group = rows(#"[{"sessionId":"g","kind":"channel","group":true,"faces":[{"id":"ada","agent":{"avatar":"a"}}]}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: group, bots: [], asking: []).isEmpty)
        print("BotWidgetFeedTests passed")
    }
}
