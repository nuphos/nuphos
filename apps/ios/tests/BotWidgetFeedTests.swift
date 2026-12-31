import Foundation

@main
enum BotWidgetFeedTests {
    static func main() async {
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
        // A question snoozed until a time still to come waits on nobody, as in the app (#6646); once its time passed it waits again.
        let snoozed = rows(#"[{"sessionId":"thread-1","parentSessionId":"cy","inputRequests":[{"category":"approval","snoozedUntil":"2999-01-01T00:00:00Z"}]}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: channels, bots: bots, asking: snoozed)[2].state == .read)
        let back = rows(#"[{"sessionId":"thread-1","parentSessionId":"cy","inputRequests":[{"category":"approval","snoozedUntil":"2000-01-01T00:00:00Z"}]}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: channels, bots: bots, asking: back)[2].state == .waiting)

        // A name the widget cannot read is not shown as it came.
        let sealed = rows(#"[{"sessionId":"ada","title":"sealed-for:name:e2e1.1.AAAA","avatar":"05-rembrandt"}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: [], bots: sealed, asking: []).map(\.name) == ["Bot"])

        // A read receipt that caught up clears unread.
        let read = rows(#"[{"sessionId":"c","kind":"channel","faces":[{"id":"ada","agent":{"avatar":"a"}}],"activitySeq":3,"readSeq":3}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: read, bots: bots, asking: []).first { $0.sessionId == "c" }?.state == .read)
        // The viewer wrote last: the bubble is the Bot's, so it gets no post rather than the viewer's words (#6570).
        let wrote = rows(#"[{"sessionId":"c","kind":"channel","faces":[{"id":"ada","agent":{"avatar":"a"}}],"lastMessage":{"text":"Thanks!","mine":true}}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: wrote, bots: bots, asking: []).first { $0.sessionId == "c" }?.lastMessage == nil)
        // A group chat is never a Bot's chat, and must not hide a Bot without a 1:1 chat (#7359).
        let group = rows(#"[{"sessionId":"g","kind":"channel","group":true,"agentSessionIds":["ben"],"faces":[{"id":"ben","agent":{"avatar":"06-x"}}]}]"#)
        precondition(BotWidgetFeed.bots(team: "t", channels: group, bots: [], asking: []).isEmpty)
        precondition(BotWidgetFeed.bots(team: "t", channels: group, bots: bots, asking: []).map(\.botId).contains("ben"), "a Bot only in a group chat disappeared from the widget")

        // The app is not running and its snapshot is stale: the widget lists the server itself, one query per list,
        // with the shared sign-in's token, and a failed list leaves nothing to show instead of a half list.
        let session = SharedShareSession.Record(loginID: UUID(), leaseID: UUID(), token: "tok", accountID: "a",
                                                backend: URL(string: "https://api.example.test")!, context: .init(teamID: "t"))
        let stale = [BotWidgetSnapshot.Bot(teamId: "t", sessionId: "ada", botId: "ada", name: "Ada", avatar: "05-rembrandt",
                                           avatarBackground: nil, runtime: nil, lastActiveAt: .distantPast, lastMessage: nil, state: .read)]
        precondition(stale[0].state == .read)
        var seen: [String] = []
        let fresh = try! await BotWidgetFeed.fetch(session: session) { request in
            let query = request.url!.query!
            precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok" && query.contains("teamId=t"))
            seen.append(query)
            let body = query.contains("bots=true") ? #"{"conversations":[{"sessionId":"ada","title":"Ada","avatar":"05-rembrandt","lastActiveAt":"2026-12-06T06:00:00Z","activitySeq":2,"readSeq":1}]}"#
                : query.contains("pendingDecision=true") ? #"{"conversations":[]}"# : #"{"conversations":[]}"#
            return Data(body.utf8)
        }
        precondition(seen.count == 4, "\(seen)")
        precondition(fresh?.first?.name == "Ada" && fresh?.first?.state == .unread, "\(String(describing: fresh))")
        let broken = try! await BotWidgetFeed.fetch(session: session) { request in
            request.url!.query!.contains("pendingDecision=true") ? nil : Data(#"{"conversations":[]}"#.utf8)
        }
        precondition(broken == nil)

        // What the timeline shows: the server's list over a stale file, the file only when the list fails or nobody is signed in.
        let staleFile = BotWidgetSnapshot(bots: stale)
        func server(_ request: URLRequest) -> Data {
            Data((request.url!.query!.contains("bots=true") ? #"{"conversations":[{"sessionId":"ada","title":"Ada","avatar":"05-rembrandt","activitySeq":2,"readSeq":1}]}"# : #"{"conversations":[]}"#).utf8)
        }
        let shown = await BotWidgetFeed.snapshot(session: { session }, get: { server($0) }, file: { staleFile })
        precondition(shown?.bots.first?.state == .unread, "the widget showed a stale snapshot: \(String(describing: shown?.bots.first?.state))")
        let offline = await BotWidgetFeed.snapshot(session: { session }, get: { _ in nil }, file: { staleFile })
        precondition(offline == staleFile)
        let signedOut = await BotWidgetFeed.snapshot(session: { nil }, get: { _ in nil }, file: { nil })
        precondition(signedOut == nil)

        // Data sharing is off: the server refuses a request that names the notice. Nothing is shown and
        // the file goes, while a list that fails in any other way keeps it.
        let refusal = Data(#"{"error":{"code":"ai_consent_required","message":"Review the notice"}}"#.utf8)
        for (body, status, sharing) in [(refusal, 403, false), (Data(#"{"error":{"code":"forbidden"}}"#.utf8), 403, true), (Data(), 503, true)] {
            var kept: BotWidgetSnapshot? = staleFile
            let withdrawn = await BotWidgetFeed.snapshot(session: { session }, get: { request in
                guard request.value(forHTTPHeaderField: "x-nuphos-ai-consent-version") == SharedShareSession.aiConsentVersion else { return server(request) }
                return try BotWidgetFeed.answer(body, status: status)
            }, file: { kept }, remove: { kept = nil })
            precondition(withdrawn == (sharing ? staleFile : nil), "\(status): the widget lists \(String(describing: withdrawn?.bots.map(\.name)))")
            precondition(kept == withdrawn, "\(status): the file the Bot picker reads")
        }
        // Another account signed in while the refusal was on its way: its file stays.
        var signedIn = session
        let switched = await BotWidgetFeed.snapshot(session: { signedIn }, get: { _ in
            signedIn.loginID = UUID(); signedIn.accountID = "b"
            throw BotWidgetFeed.NotSharing()
        }, file: { staleFile }, remove: { preconditionFailure("removed another sign-in's file") })
        precondition(switched == staleFile)

        // Signed out, or switched to another account, while the lists were loading: the previous
        // sign-in's Bots are not shown, only the file the app cleared or rewrote.
        var other = session
        other.loginID = UUID(); other.token = "tok-b"; other.accountID = "b"
        for next in [nil, other] {
            var current: SharedShareSession.Record? = session
            let changed = await BotWidgetFeed.snapshot(session: { current }, get: { request in
                current = next
                return server(request)
            }, file: { nil })
            precondition(changed == nil, "the widget showed the previous sign-in's Bots: \(String(describing: changed?.bots.map(\.name)))")
        }
        print("BotWidgetFeedTests passed")
    }
}
