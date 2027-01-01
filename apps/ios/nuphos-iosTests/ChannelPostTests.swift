import Foundation
import Testing
@testable import nuphos_ios

enum ChannelPostTests {
    @Test static func run() {
        readsTypingProviders()
        readsATeammatesBotFace()
        readsPeopleAgentsAndFiles()
        skipsMessagesWithoutASenderOrContent()
        startsARunAtEachNewSender()
        putsATimeAboveAPostAfterAPause()
        keepsSendingPostsUntilTheChatReturnsThem()
        placesPausedLinesAndTypingInOrder()
        placesQuestionsWhereTheyWereAsked()
        decodesChatsFromTheList()
        renamingTheBotChangesTheRevision()
        aGroupChatWithOneBotIsNotItsChat()
        readsAndQuotesReplies()
        readsInboxAnswersAsTheAnswerersPosts()
        marksTheLastAnswerOfEachInboxCard()
        keepsTheAskedBubble()
        keepsChatAnswersAsReplies()
        readsBotPresence()
        showsTheBackendsSentenceForABotThatCannotReply()
        offersOnlyMyBotsNotHereYet()
        offersTeammatesPublicBotsNotHereYet()
        saysWhatLeavingDoes()
        carriesAnArtifactAndShowsItOnce()
        print("Chat posts, runs, sending and timeline passed")
    }

    private static func readsTypingProviders() {
        for provider in ["codex", "grok", nil] as [String?] {
            let field = provider.map { ",\"provider\":\"\($0)\"" } ?? ""
            let data = Data("{\"sessionId\":\"bot\",\"title\":\"Bot\",\"ownerId\":\"owner\"\(field)}".utf8)
            let agent = try! JSONDecoder().decode(ChannelAgent.self, from: data)
            #expect(agent.provider == provider)
        }
    }

    private static func readsATeammatesBotFace() {
        let data = Data("{\"sessionId\":\"bot\",\"title\":\"書記官\",\"ownerId\":\"teammate\",\"avatar\":\"07-ada\"}".utf8)
        let agent = try! JSONDecoder().decode(ChannelAgent.self, from: data)
        #expect(agent.avatar == "07-ada")
    }

    private static func message(_ id: String, sender: [String: JSONValue], source: String? = nil, sentAt: String = "2026-11-03T09:00:00.000Z",
                                parts: [JSONValue]) -> ChatMessage {
        var metadata: [String: JSONValue] = ["version": .number(1), "sender": .object(sender), "sentAt": .string(sentAt)]
        if let source { metadata["sourceSessionId"] = .string(source) }
        var message = ChatMessage(id: id, role: .user, parts: parts.map(ChatPart.init(json:)), createdAt: nil)
        message.metadata = .object(metadata)
        return message
    }

    private static func person(_ id: String, _ name: String) -> [String: JSONValue] {
        ["type": .string("user"), "id": .string(id), "displayName": .string(name)]
    }

    private static let agent: [String: JSONValue] = [
        "type": .string("agent"), "id": .string("agent-1"), "displayName": .string("Ops"), "agentRuntime": .string("codex"),
    ]

    private static func text(_ value: String) -> JSONValue { .object(["type": .string("text"), "text": .string(value)]) }

    private static func readsAndQuotesReplies() {
        var reply = message("m2", sender: person("me", "Bruce"), parts: [text("On it")])
        if case .object(var metadata) = reply.metadata {
            metadata["replyTo"] = .object(["id": .string("m1"), "authorName": .string("Ops"), "text": .string("Deploy?")])
            reply.metadata = .object(metadata)
        }
        #expect(ChannelPost(reply)?.replyTo == ChannelReply(id: "m1", authorName: "Ops", text: "Deploy?"))
        let original = ChannelPost(message("m1", sender: agent, parts: [text(String(repeating: "x", count: 250))]))!
        #expect(original.replyTo == nil)
        #expect(original.asReply == ChannelReply(id: "m1", authorName: "Ops", text: String(repeating: "x", count: 200)))
    }

    /// An answer given in the Inbox: the answerer's own post, quoting the question.
    private static func answer(_ id: String, by sender: [String: JSONValue], request: String?, answer: String,
                               question: String = "Ship it?", answeredIn: String? = "inbox") -> ChatMessage {
        var message = message(id, sender: sender, parts: [text(answer)])
        if case .object(var metadata) = message.metadata {
            metadata["replyTo"] = .object(["authorName": .string("Scribe"), "text": .string(question)])
            if let answeredIn { metadata["answeredIn"] = .string(answeredIn) }
            metadata["source"] = .string("nuphos")
            if let request { metadata["requestId"] = .string(request) }
            message.metadata = .object(metadata)
        }
        return message
    }

    private static func readsInboxAnswersAsTheAnswerersPosts() {
        let post = ChannelPost(answer("a1", by: person("me", "Bruce"), request: "req-1", answer: "Ship it"))!
        #expect(!post.isRecord && !post.isAgent && post.isMine(viewerId: "me") && post.text == "Ship it")
        // The question is quoted as the asking Bot's; it is not a post here, so there is nowhere to jump.
        #expect(post.replyTo == ChannelReply(id: nil, authorName: "Scribe", text: "Ship it?"))
        #expect(post.inboxRequest == "req-1")
        // Answered on the card in the chat: an answer post too, but not one from the Inbox.
        let inChat = ChannelPost(answer("a2", by: person("me", "Bruce"), request: "req-1", answer: "x", answeredIn: nil))!
        // Its quote names the request, so a tap reaches the answered card.
        #expect(inChat.inboxRequest == nil && inChat.replyTo == ChannelReply(id: "req-1", authorName: "Scribe", text: "Ship it?"))
    }

    private static func marksTheLastAnswerOfEachInboxCard() {
        let diana = person("diana", "Diana")
        let posts = [
            ChannelPost(answer("a1", by: diana, request: "req-1", answer: "Friday", question: "When?"))!,
            ChannelPost(answer("a2", by: diana, request: "req-1", answer: "Staging", question: "Where?"))!,
            ChannelPost(answer("b1", by: person("me", "Bruce"), request: "req-2", answer: "Yes"))!,
            ChannelPost(message("p", sender: person("me", "Bruce"), parts: [text("Thanks")]))!,
            // Answered on the card in the chat: no line.
            ChannelPost(answer("c1", by: person("me", "Bruce"), request: "req-3", answer: "Later", answeredIn: nil))!,
        ]
        let rows = ChannelPost.items(posts: posts, events: [], typing: [])
        #expect(rows.map(\.id) == ["time.a1", "post.a1", "post.a2", "answered.a2", "post.b1", "answered.b1", "post.p", "post.c1"], "\(rows.map(\.id))")
        // The line sits on the side of the card's last answer.
        #expect(rows[3].item == .answeredInInbox(posts[1]) && rows[5].item == .answeredInInbox(posts[2]))
        // One bubble per question: the answerer's face and name only on the first.
        #expect(firsts(ChannelPost.items(posts: posts, events: [], typing: [])) == ["a1", "b1"])
    }

    /// After a relaunch the records alone bring back each card's bubble, once, where it was asked.
    private static func keepsTheAskedBubble() {
        let me = person("me", "Bruce")
        let posts = ["a1", "a2"].enumerated().map { index, id in
            var record = answer(id, by: me, request: "req-1", answer: "Yes", question: "Part \(index)?", answeredIn: nil)
            if case .object(var metadata) = record.metadata {
                metadata["askedCard"] = .object(["question": .string("Plan the launch"), "at": .string("2020-01-01T00:00:00.000Z")])
                record.metadata = .object(metadata)
            }
            return ChannelPost(record)!
        }
        let rows = ChannelPost.items(posts: posts, events: [], typing: [])
        #expect(rows.map(\.id).filter { $0.hasPrefix("resolved.") } == ["resolved.req-1"], "\(rows.map(\.id))")
        #expect(rows.first?.item == .answeredQuestion("Plan the launch"))
        #expect(posts.allSatisfy { $0.replyTo?.id == "req-1" })
    }

    /// Recorded answers replace the local placeholder and keep their original quotes.
    private static func keepsChatAnswersAsReplies() {
        let me = person("me", "Bruce")
        let posts = [
            ChannelPost(answer("a1", by: me, request: "req-1", answer: "Friday (Recommended), Monday", question: "When? Soon.", answeredIn: nil))!,
            ChannelPost(answer("a2", by: me, request: "req-1", answer: "Staging", question: "Where?", answeredIn: nil))!,
            ChannelPost(message("p", sender: me, parts: [text("Thanks")]))!,
        ]
        let sent = SubmittedAnswer(id: "req-1", lines: [.init(question: "When?", answer: "Friday")], at: posts[0].sentAt)
        let rows = ChannelPost.items(posts: posts, events: [], typing: [], submitted: [sent])
        #expect(rows.map(\.id) == ["time.a1", "post.a1", "post.a2", "post.p"])
        guard case .post(let first, _) = rows[1].item else { Issue.record("Missing reply"); return }
        #expect(first.replyTo?.text == "When? Soon.")
        #expect(first.chatRequest == "req-1")
        #expect(first.replyTo?.id == "req-1")

        let waiting = ChannelPost.items(posts: [posts[2]], events: [], typing: [], submitted: [sent])
        #expect(waiting.contains { $0.id == "post.submitted.req-1.0" })
    }

    private static func readsPeopleAgentsAndFiles() {
        let upload: JSONValue = .object([
            "type": .string("transfer-upload"), "groupId": .string("g-up"), "status": .string("ready"),
            "files": .array([.object(["fileName": .string("crash.png"), "size": .number(10)])]),
        ])
        let mine = ChannelPost(message("m1", sender: person("me", "Bruce"), parts: [text("Look"), upload]))!
        #expect(mine.text == "Look" && !mine.isAgent && mine.isMine(viewerId: "me") && !mine.isMine(viewerId: "other"))
        #expect(mine.uploads.map(\.groupId) == ["g-up"] && mine.uploads.first?.files.first?.fileName == "crash.png")
        #expect(mine.sentAt == ISO8601DateFormatter().date(from: "2026-11-03T09:00:00Z"))

        let pushed: JSONValue = .object(["type": .string("transfer-download"), "groupId": .string("g-1")])
        let pushed2: JSONValue = .object(["type": .string("transfer-download"), "groupId": .string("g-2")])
        let reply = ChannelPost(message("m2", sender: agent, source: "agent-1", parts: [text("Done"), pushed, pushed2]))!
        // An agent's own words are never the viewer's, even under a matching id.
        #expect(reply.isAgent && reply.senderId == "agent-1" && !reply.isMine(viewerId: "agent-1"))
        #expect(reply.runtime == "codex" && reply.downloads == ["g-1", "g-2"])
        // A file may go without words, as in any chat.
        #expect(ChannelPost(message("m3", sender: person("me", "Bruce"), parts: [upload]))?.text == "")
    }

    private static func skipsMessagesWithoutASenderOrContent() {
        #expect(ChannelPost(ChatMessage.user("no metadata")) == nil)
        #expect(ChannelPost(message("m", sender: person("me", "Bruce"), parts: [])) == nil)
        #expect(ChannelPost(message("m", sender: ["type": .string("user"), "id": .string("me")], parts: [text("hi")])) == nil)
        // A chat shows only what people and agents post, never a system notice.
        let system: [String: JSONValue] = ["type": .string("system"), "id": .string("nuphos"), "displayName": .string("Nuphos")]
        #expect(ChannelPost(message("m", sender: system, parts: [text("Release Helper finished a turn.")])) == nil)
        // Except the record an answer to a question leaves: a line, not a post.
        let decision: [String: JSONValue] = ["type": .string("system"), "id": .string("nuphos:decision"),
                                             "displayName": .string("Nuphos")]
        let record = ChannelPost(message("r", sender: decision, parts: [text("Yuanlin answered: Ship? → Ship it")]))
        #expect(record?.isRecord == true)
        let rows = ChannelPost.items(posts: [record!], events: [], typing: [])
        #expect(rows.map(\.item) == [.time(record!.sentAt!), .record("Yuanlin answered: Ship? → Ship it")])
        // And the record a change of owner leaves when the owner leaves the chat.
        let owner: [String: JSONValue] = ["type": .string("system"), "id": .string("nuphos:chat"),
                                          "displayName": .string("Nuphos")]
        let handed = ChannelPost(message("o", sender: owner, parts: [text("Ann left. Bruce now owns this chat.")]))
        #expect(handed?.isRecord == true)
    }

    private static func post(_ id: String, _ sender: String, at seconds: TimeInterval, sending: Bool = false) -> ChannelPost {
        ChannelPost(id: id, senderId: sender, isAgent: false, name: sender, text: id,
                    sentAt: Date(timeIntervalSince1970: seconds), sending: sending)
    }

    private static func firsts(_ items: [(id: String, item: ChannelItem)]) -> [String] {
        items.compactMap { if case .post(let post, true) = $0.item { return post.id }; return nil }
    }

    private static func startsARunAtEachNewSender() {
        let items = ChannelPost.items(posts: [post("a", "x", at: 1), post("b", "x", at: 2), post("c", "y", at: 3), post("d", "x", at: 4)],
                                      events: [], typing: [])
        #expect(firsts(items) == ["a", "c", "d"])
    }

    private static func putsATimeAboveAPostAfterAPause() {
        let items = ChannelPost.items(posts: [post("a", "x", at: 0), post("b", "x", at: 60), post("c", "x", at: 60 + ChatTime.separatorInterval + 1)],
                                      events: [], typing: [])
        #expect(items.map(\.id) == ["time.a", "post.a", "post.b", "time.c", "post.c"])
        // The sender's name shows again under the time.
        #expect(firsts(items) == ["a", "c"])
    }

    private static func keepsSendingPostsUntilTheChatReturnsThem() {
        let sending = [post("s1", "me", at: 5, sending: true), post("s2", "me", at: 6, sending: true)]
        #expect(ChannelPost.stillSending(stored: [post("s1", "me", at: 5)], sending: sending).map(\.id) == ["s2"])
        #expect(ChannelPost.stillSending(stored: [], sending: sending).count == 2)
        // A post on its way is the newest even when this device's clock runs behind.
        let items = ChannelPost.items(posts: [post("old", "x", at: 100), post("s", "me", at: 1, sending: true)], events: [], typing: [])
        #expect(items.map(\.id) == ["time.old", "post.old", "post.s"])
        // After a pause it carries its time while sending, so being returned changes no rows.
        let later = 100 + ChatTime.separatorInterval + 1
        let sent = ChannelPost.items(posts: [post("old", "x", at: 100), post("s", "me", at: later, sending: true)], events: [], typing: [])
        let returned = ChannelPost.items(posts: [post("old", "x", at: 100), post("s", "me", at: later)], events: [], typing: [])
        #expect(sent.map(\.id) == ["time.old", "post.old", "time.s", "post.s"] && returned.map(\.id) == sent.map(\.id))
    }

    private static func placesPausedLinesAndTypingInOrder() {
        let paused = AgentConversationDetail.TimelineEvent(at: Date(timeIntervalSince1970: 2.5), text: "Agents paused", kind: "agents_paused")
        let joined = AgentConversationDetail.TimelineEvent(at: Date(timeIntervalSince1970: 1.5), text: "Clark joined")
        // A kind this client does not show, such as an older server's agent_reply_failed, adds no row.
        let unknown = AgentConversationDetail.TimelineEvent(at: Date(timeIntervalSince1970: 3.5), text: "Ops couldn’t reply.", kind: "agent_reply_failed")
        let typing = [ChannelAgent(sessionId: "agent-1", title: "Ops", ownerId: "me")]
        let items = ChannelPost.items(posts: [post("a", "x", at: 1), post("b", "x", at: 2), post("c", "x", at: 3)],
                                      events: [paused, joined, unknown], typing: typing)
        #expect(items.map(\.id) == ["time.a", "post.a", "post.b", "paused.2.5", "post.c", "typing"])
        #expect(items.last?.item == .typing(typing))
        // The line between two posts does not split their sender's run.
        #expect(firsts(items) == ["a"])
        #expect(ChannelPost.items(posts: [], events: [], typing: []).isEmpty)
    }

    private static func placesQuestionsWhereTheyWereAsked() {
        let ask = { (id: String, at: String) in
            BotQuestion(sessionId: "bot", title: "Bot", request: .init(
                id: id, category: "approval", question: "Ship?", options: ["Yes"], askedAt: at))
        }
        let items = ChannelPost.items(posts: [post("a", "x", at: 1), post("b", "x", at: 3)], events: [], typing: [],
                                      questions: [ask("q2", "1970-01-01T00:00:02Z"), ask("q4", "1970-01-01T00:00:04.000Z")])
        #expect(items.map(\.id) == ["time.a", "post.a", "question.bot:q2", "post.b", "question.bot:q4"])
    }

    private static func decodesChatsFromTheList() {
        let json = #"{"conversations":[{"sessionId":"c1","title":"release","kind":"channel","activitySeq":3,"readSeq":1},{"sessionId":"a1","title":"agent"}],"hasMore":false}"#
        let page = try! JSONDecoder().decode(AgentConversationsPage.self, from: Data(json.utf8))
        #expect(page.conversations.map(\.isChannel) == [true, false])
        let detail = try! JSONDecoder().decode(AgentConversationDetail.self, from: Data(
            #"{"kind":"channel","messageCount":4,"transcriptUpdatedAt":"t"}"#.utf8))
        #expect(detail.isChannel && detail.messageCount == 4 && detail.transcriptUpdatedAt == "t")
    }

    private static func renamingTheBotChangesTheRevision() {
        func probe(title: String, avatar: String = "05", count: Int = 3) -> AgentConversationDetail {
            let json = #"{"kind":"channel","title":"\#(title)","transcriptUpdatedAt":"t1","messageCount":\#(count),"messages":[],"faces":[{"id":"bot-1","name":"\#(title)","agent":{"avatar":"\#(avatar)"}}]}"#
            return try! JSONDecoder().decode(AgentConversationDetail.self, from: Data(json.utf8))
        }
        let helper = probe(title: "Helper")
        #expect(probe(title: "Helper").channelRevision == helper.channelRevision, "an unchanged chat keeps its revision")
        #expect(probe(title: "Scout").channelRevision != helper.channelRevision, "renaming the Bot changes it without a post")
        #expect(probe(title: "Helper", avatar: "07").channelRevision != helper.channelRevision, "a new face changes it")
        #expect(probe(title: "Helper", count: 4).channelRevision != helper.channelRevision, "a new post still changes it")
    }

    private static func aGroupChatWithOneBotIsNotItsChat() {
        func detail(_ group: String) -> AgentConversationDetail {
            let json = #"{"kind":"channel",\#(group)"faces":[{"id":"bot-1","name":"Helper","agent":{"avatar":"05"}}]}"#
            return try! JSONDecoder().decode(AgentConversationDetail.self, from: Data(json.utf8))
        }
        #expect(detail("").botId == "bot-1", "a chat with only a Bot is its 1:1 chat")
        #expect(detail(#""group":true,"#).botId == nil, "a group chat with one Bot is not")
    }

    private static func readsBotPresence() {
        func agent(_ id: String, _ presence: String?) -> ChannelAgent {
            let field = presence.map { ",\"presence\":\($0)" } ?? ""
            let data = Data("{\"sessionId\":\"\(id)\",\"title\":\"\(id.capitalized)\",\"ownerId\":\"o\"\(field)}".utf8)
            return try! JSONDecoder().decode(ChannelAgent.self, from: data)
        }
        let cases: [(String, BotPresence.Tone, String)] = [
            (#"{"state":"online"}"#, .ready, "Online"),
            (#"{"state":"busy"}"#, .ready, "Busy"),
            (#"{"state":"offline","reason":"computer_offline"}"#, .down, "Offline"),
            (#"{"state":"offline","reason":"sign_in_required"}"#, .waiting, "Needs sign-in"),
            (#"{"state":"offline","reason":"usage_limit","resetsAt":"2026-11-23T00:00:00Z"}"#, .down, "Out of usage"),
            (#"{"state":"offline","reason":"runtime_deleted"}"#, .down, "Unavailable"),
        ]
        for (json, tone, word) in cases {
            let tag = agent("bot", json).presence!.tag
            #expect(tag.tone == tone && tag.word == word, Comment(rawValue: json))
        }
        #expect(agent("bot", nil).presence == nil)
        #expect(agent("bot", cases[4].0).presence?.resetsAt == "2026-11-23T00:00:00Z")

        let away = agent("scribe", cases[2].0), online = agent("atlas", cases[0].0)
        #expect(BotPresence.offlineStrip([online, away], botId: nil) == nil)
        #expect(BotPresence.offlineStrip([online, away], botId: "atlas") == nil)
        #expect(BotPresence.offlineStrip([away], botId: "scribe")?.hasPrefix("The computer running this runtime is offline") == true)
        #expect(BotPresence.offlineStrip([online, agent("x", cases[3].0)], botId: "x") == nil)

        // #8830: a connected computer without the agent says why, in the backend's words.
        let gone = agent("quill", #"{"state":"offline","reason":"agent_unavailable","message":"Codex is not installed on this computer."}"#)
        #expect(BotPresence.offlineStrip([gone], botId: "quill") == "Codex is not installed on this computer.")
        #expect(BotPresence.offlineStrip([gone], botId: nil) == nil)
    }

    /// #7214: the backend words why; a backend older than that gets one plain sentence.
    private static func showsTheBackendsSentenceForABotThatCannotReply() {
        let json = #"{"state":"offline","reason":"sign_in_required","message":"This Bot is signed out on its computer.","action":"sign_in"}"#
        let sent = try! JSONDecoder().decode(BotPresence.self, from: Data(json.utf8))
        #expect(sent.note() == "This Bot is signed out on its computer.")
        #expect(BotPresence(state: "offline", reason: "usage_limit").note() == "This Bot can’t reply right now.")
        #expect(BotPresence(state: "offline", reason: "owner_removed", message: " ").note() == "This Bot can’t reply right now.")
        for presence in [BotPresence(state: "online"), BotPresence(state: "busy")] {
            #expect(presence.note() == nil)
        }

        // A Bot out of usage also says when it can reply again, while that is still ahead.
        let now = NuphosAPI.parseDate("2026-12-15T10:00:00.000Z")!
        func out(_ resetsAt: String) -> BotPresence {
            BotPresence(state: "offline", reason: "usage_limit", resetsAt: resetsAt, message: "This Bot ran out of usage.")
        }
        #expect(out("2026-12-15T13:20:00.000Z").note(now: now) == "This Bot ran out of usage. It can reply again in 3h 20m.")
        #expect(out("2026-12-15T09:00:00.000Z").note(now: now) == "This Bot ran out of usage.")
    }

    private static func offersOnlyMyBotsNotHereYet() {
        let json = #"{"conversations":[{"sessionId":"scribe","title":"Scribe","avatar":"07"},{"sessionId":"atlas","title":"Atlas","avatar":"03","presence":{"state":"offline","reason":"computer_offline"}},{"sessionId":"task","title":"A task"},{"sessionId":"room","title":"Room","kind":"channel","avatar":"01"}],"hasMore":false}"#
        let bots = try! JSONDecoder().decode(AgentConversationsPage.self, from: Data(json.utf8)).conversations
        let here = [ChannelAgent(sessionId: "scribe", title: "Scribe", ownerId: "me")]
        let addable = bots.addable(to: here)
        #expect(addable.map(\.sessionId) == ["atlas"])
        #expect(addable[0].presence?.tag.tone == .down)
    }

    private static func offersTeammatesPublicBotsNotHereYet() {
        let json = #"[{"id":"me","name":"Me","email":"me@example.com","bots":[{"sessionId":"scribe","name":"Scribe","avatar":"07","public":true}]},{"id":"riley","name":"Riley Chen","email":"rc@example.com","bots":[{"sessionId":"atlas","name":"Atlas","avatar":"03","public":true},{"sessionId":"diary","name":"Diary","avatar":"04","public":false},{"sessionId":"here","name":"Here","avatar":"05","public":true}]}]"#
        let directory = try! JSONDecoder().decode([TeamDirectoryMember].self, from: Data(json.utf8))
        let here = [ChannelAgent(sessionId: "here", title: "Here", ownerId: "riley")]
        let bots = directory.teammateBots(viewerId: "me", notIn: here)
        #expect(bots == [TeammateBot(id: "atlas", name: "Atlas · Riley Chen", email: "rc@example.com")])
        // New Group Chat's search finds it by its name, its owner's name and their email.
        for search in ["", "atlas", " riley ", "RC@example"] {
            #expect(bots.filter { InviteRows.matches(search, $0.name, $0.email) } == bots, "\(search)")
        }
        #expect(!bots.contains { InviteRows.matches("morgan", $0.name, $0.email) })
        #expect(directory.teammateBots(viewerId: nil, notIn: []).isEmpty)
    }

    private static func carriesAnArtifactAndShowsItOnce() {
        let report = JSONValue.object([
            "type": .string("tool-render_artifact"), "toolCallId": .string("call-1"), "state": .string("output-available"),
            "input": .object(["artifactId": .string("report"), "title": .string("Latency report"),
                              "kind": .string("html"), "content": .string("<h1>Latency</h1>")]),
        ])
        let post = ChannelPost(message("m1", sender: agent, parts: [report]))!
        #expect(post.artifacts == [.artifact(id: "call-1", title: "Latency report", kind: "html", content: "<h1>Latency</h1>")])
        // A person's message cannot bring one.
        #expect(ChannelPost(message("m2", sender: person("me", "Bruce"), parts: [report])) == nil)
        // The Bot's own turn made the same call: the post's card is the only one.
        let items = ChannelPost.items(posts: [post], events: [], typing: [], cards: [(at: .now, card: post.artifacts[0])])
        #expect(!items.contains { $0.id == "card.call-1" })
    }

    private static func saysWhatLeavingDoes() {
        let riley = (id: "riley", name: "Riley Chen", isOwner: false)
        let owner = (id: "me", name: "Me", isOwner: true), member = (id: "me", name: "Me", isOwner: false)
        #expect(ChannelLeave(people: [owner, riley, (id: "sam", name: "Sam", isOwner: false)], viewerId: "me") == .handsOver(to: "Riley Chen"))
        #expect(ChannelLeave(people: [(id: "o", name: "O", isOwner: true), member], viewerId: "me") == .leaves)
        #expect(ChannelLeave(people: [owner], viewerId: "me") == .archives)
        #expect(ChannelLeave(people: [], viewerId: "me") == .archives)
    }
}
