import Foundation

/// The widget's list rows read the keys `AgentConversation` reads, and decide a Bot, its chat and a waiting
/// question the same way (#6057).
@main
enum BotWidgetFeedParityTests {
    static func main() throws {
        let fixtures = [
            #"{"sessionId":"bot","avatar":"05-rembrandt","title":"Ada","inputRequests":[{"id":"q","question":"?","category":"approval"}]}"#,
            #"{"sessionId":"task","title":"A task"}"#,
            #"{"sessionId":"chat","kind":"channel","faces":[{"id":"ada","name":"Ada","agent":{"avatar":"05-rembrandt"}}]}"#,
            #"{"sessionId":"group","kind":"channel","group":true,"faces":[{"id":"ada","name":"Ada","agent":{"avatar":"05-rembrandt"}}]}"#,
            #"{"sessionId":"two","kind":"channel","faces":[{"id":"ada","name":"Ada","agent":{"avatar":"a"}},{"id":"u","name":"U"}]}"#,
            #"{"sessionId":"pref","avatar":"a","botOnboarding":"active","inputRequests":[{"id":"q","question":"?","category":"preference"}]}"#,
            #"{"sessionId":"mine","kind":"channel","faces":[{"id":"ada","name":"Ada","agent":{"avatar":"a"}}],"lastMessage":{"text":"Hi","mine":true}}"#,
            #"{"sessionId":"said","kind":"channel","faces":[{"id":"ada","name":"Ada","agent":{"avatar":"a"}}],"lastMessage":{"text":"Hi"}}"#,
            #"{"sessionId":"pref2","avatar":"a","inputRequests":[{"id":"q","question":"?","category":"preference"}]}"#,
            #"{"sessionId":"later","avatar":"a","inputRequests":[{"id":"q","question":"?","category":"approval","snoozedUntil":"2999-01-01T00:00:00Z"}]}"#,
            #"{"sessionId":"past","avatar":"a","inputRequests":[{"id":"q","question":"?","category":"approval","snoozedUntil":"2000-01-01T00:00:00Z"}]}"#,
        ]
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        for json in fixtures {
            let data = Data(json.utf8)
            let app = try decoder.decode(AgentConversation.self, from: data)
            let row = try decoder.decode(BotWidgetFeed.Row.self, from: data)
            precondition(app.isBot == row.isBot && app.botId == row.botId && app.isWaiting == row.isWaiting
                && app.isChannel == row.isChannel && (row.name.isEmpty || row.name == app.displayTitle)
                && app.lastMessage?.text == row.lastMessage?.text && app.lastMessage?.mine == row.lastMessage?.mine, json)
        }
        print("BotWidgetFeedParityTests passed")
    }
}
