import Foundation

/// An agent brought into a chat (`GET /agent/conversations/:id/agents`).
struct ChannelAgent: Decodable, Equatable, Identifiable, Sendable {
    let sessionId: String
    let title: String
    let ownerId: String
    var provider: String? = nil
    /// Its face, which every member of the chat reads, whoever owns the Bot.
    var avatar: String? = nil
    /// The tint its face sits on; nil for none.
    var avatarBackground: String? = nil
    /// Whether it can reply now, as the server works it out; nil from a server without it.
    var presence: BotPresence? = nil
    /// Its turn that answers this chat, which the server tells every member with none of the
    /// turn's words (#8055); nil when no turn does, or from a server without it.
    var runtimeState: JSONValue? = nil
    var id: String { sessionId }

    /// Whether a line in the chat says it is at work. `own` is this device's reading of its
    /// runtime, which only those who can open its Task have; it wins over the chat's listing
    /// (Desktop's `stateIn`). A turn held on a question or a tool approval shows no line: its
    /// card answers it.
    func working(in channelId: String, own: RuntimeObservation?) -> Bool {
        guard let turn = own ?? runtimeState.map({ RuntimeObservation(snapshot: $0, observedAt: 0) }) else { return false }
        return turn.typing(in: channelId) && !turn.holdsRequest
    }
}

/// Whether a Bot can reply now (`presence`), read as Desktop and Android read it.
struct BotPresence: Codable, Hashable, Sendable {
    let state: String
    var reason: String? = nil
    var resetsAt: String? = nil
    /// Why it cannot reply, in the request's language (#7214).
    var message: String? = nil

    enum Tone { case ready, waiting, down }

    /// Its dot's tone and the word beside it.
    var tag: (tone: Tone, word: String) {
        switch (state, reason) {
        case ("online", _): (.ready, String(localized: "Online"))
        case ("busy", _): (.ready, String(localized: "Busy"))
        case (_, "computer_offline"): (.down, String(localized: "Offline"))
        case (_, "sign_in_required"): (.waiting, String(localized: "Needs sign-in"))
        case (_, "usage_limit"): (.down, String(localized: "Out of usage"))
        default: (.down, String(localized: "Unavailable"))
        }
    }

    /// Why it cannot reply, as the backend words it (#7214); a backend older than that gets one plain sentence. Nil while it can.
    /// A Bot out of usage also says when it can reply again, worked out here so the time stays current.
    func note(now: Date = .now) -> String? {
        guard state == "offline" else { return nil }
        let why = message.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
            ?? String(localized: "This Bot can’t reply right now.")
        guard reason == "usage_limit", let time = RuntimeQuota.resetsDuration(resetsAt.flatMap(NuphosAPI.parseDate), now: now) else {
            return why
        }
        let next = String(localized: "It can reply again in \(time).")
        // Its own key: "%@ %@" is a chat timestamp, and Japanese and Chinese join these two without a space.
        return String(localized: "bot.presence.note", defaultValue: "\(why) \(next)")
    }

    /// The line above the composer while a Bot's own chat has its computer away, said as its
    /// Task does, or its agent not available on a connected one, in the backend's words. A group chat says nothing: its Bots list shows whether each can reply, and
    /// only a Bot's owner can bring it back.
    static func offlineStrip(_ agents: [ChannelAgent], botId: String?) -> String? {
        guard let presence = agents.first(where: { $0.sessionId == botId })?.presence, presence.state == "offline" else { return nil }
        switch presence.reason {
        case "computer_offline": return String(localized: "The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.")
        case "agent_unavailable": return presence.note()
        default: return nil
        }
    }
}

/// The post a reply answers, as the server quoted it when the reply was sent.
struct ChannelReply: Equatable, Sendable {
    /// The original's id in this chat; it may since be gone.
    let id: String?
    let authorName: String
    let text: String
}

/// The card a recorded answer answered, as the server reads it for the chat's owner: its bubble
/// stays where it was asked after the card is gone.
struct AskedCard: Equatable, Sendable {
    let requestId: String
    let question: String
    let at: Date
}

/// One post in a chat, read from the stored message as the desktop's
/// `ChannelMessage` reads it: who sent it, its words, and its files.
struct ChannelPost: Equatable, Identifiable, Sendable {
    let id: String
    /// The sender's id; an agent's is its session. Consecutive posts from one sender form a run.
    let senderId: String
    let isAgent: Bool
    let name: String
    let avatar: URL?
    let runtime: String?
    let text: String
    /// A person's uploads.
    let uploads: [TransferUpload]
    /// An agent's pushed files, as their transfer groups.
    let downloads: [String]
    let sentAt: Date?
    /// The post this one replies to.
    private(set) var replyTo: ChannelReply?
    /// Shown at once, before the chat returns it.
    var sending = false
    /// An answer given here that the chat has not returned: nothing to reply or react to yet.
    var unstored = false
    var stored: Bool { !sending && !unstored }
    /// The record an answer to an agent's question leaves here: a line from Nuphos, not a post.
    var isRecord = false
    /// The question card this post answers, when its answer was given in the Inbox (#3548).
    var inboxRequest: String?
    /// The question card this post answers, when its answer was given in the chat.
    var chatRequest: String?
    var askedCard: AskedCard?
    /// The emoji people and agents reacted with, under the post.
    var reactions: [MessageReaction] = []
    /// The Nuphos objects it names, shown under it as live cards (#6602).
    var refs: [EntityRef] = []
    /// The artifacts an agent passed to the post, each shown under it as a card that opens (#9029).
    var artifacts: [ToolCard] = []

    init(id: String, senderId: String, isAgent: Bool, name: String, avatar: URL? = nil, runtime: String? = nil,
         text: String, uploads: [TransferUpload] = [], downloads: [String] = [], sentAt: Date?,
         replyTo: ChannelReply? = nil, sending: Bool = false) {
        self.id = id
        self.senderId = senderId
        self.isAgent = isAgent
        self.name = name
        self.avatar = avatar
        self.runtime = runtime
        self.text = text
        self.uploads = uploads
        self.downloads = downloads
        self.sentAt = sentAt
        self.replyTo = replyTo
        self.sending = sending
    }

    /// Nil for a message without a sender, with nothing to show, or not posted
    /// by a person or an agent: a chat shows only their posts, and the records
    /// Nuphos leaves (answers to questions, a new owner).
    init?(_ message: ChatMessage) {
        let metadata = message.metadata
        guard let sender = metadata?["sender"], let type = sender["type"]?.stringValue,
              type == "user" || type == "agent" || sender["id"]?.stringValue.map(Self.records.contains) == true,
              let senderId = sender["id"]?.stringValue else { return nil }
        let attributed = message.sender
        guard attributed != nil || type == "system" else { return nil }
        let uploads = message.parts.compactMap(TransferUpload.init)
        let downloads = message.parts.compactMap { part -> String? in
            guard case .other(let json) = part, json["type"]?.stringValue == "transfer-download" else { return nil }
            return json["groupId"]?.stringValue
        }
        let text = message.parts.compactMap { part -> String? in
            guard case .text(let value) = part, TransferUpload(part) == nil else { return nil }
            return value.text
        }.joined(separator: "\n")
        let refs = message.parts.compactMap { part -> EntityRef? in
            guard case .other(let json) = part else { return nil }
            return EntityRef(part: json)
        }
        // Only an agent's post carries artifacts, as on the desktop.
        let artifacts = type == "agent" ? message.parts.compactMap { part -> ToolCard? in
            guard case .tool(let tool) = part, tool.toolName == "render_artifact" else { return nil }
            return ToolCard(tool)
        } : []
        guard !text.isEmpty || !uploads.isEmpty || !downloads.isEmpty || !refs.isEmpty || !artifacts.isEmpty else { return nil }
        let sentAt = metadata?["sentAt"]?.stringValue.flatMap(NuphosAPI.parseDate) ?? message.createdAt
        let reply = metadata?["replyTo"]
        let replyTo = reply?["authorName"]?.stringValue.flatMap { name in
            reply?["text"]?.stringValue.map { ChannelReply(id: reply?["id"]?.stringValue, authorName: name, text: $0) }
        }
        self.init(id: message.id, senderId: senderId, isAgent: type == "agent", name: attributed?.name ?? "Nuphos",
                  avatar: attributed?.avatar, runtime: sender["agentRuntime"]?.stringValue,
                  text: text, uploads: uploads, downloads: downloads, sentAt: sentAt, replyTo: replyTo)
        isRecord = type == "system"
        let request = metadata?["requestId"]?.stringValue
        let inInbox = metadata?["answeredIn"]?.stringValue == "inbox"
        inboxRequest = inInbox ? request : nil
        chatRequest = inInbox || replyTo == nil ? nil : request
        // The question is no post here: its quote goes to the question's bubble, by request.
        if let chatRequest, let replyTo, replyTo.id == nil {
            self.replyTo = ChannelReply(id: chatRequest, authorName: replyTo.authorName, text: replyTo.text)
        }
        let card = metadata?["askedCard"]
        if let request, let replyTo, replyTo.id == nil, let question = card?["question"]?.stringValue,
           let at = card?["at"]?.stringValue.flatMap(NuphosAPI.parseDate) {
            askedCard = AskedCard(requestId: request, question: question, at: at)
            self.replyTo = ChannelReply(id: request, authorName: replyTo.authorName, text: replyTo.text)
        }
        reactions = message.reactions
        self.refs = refs
        self.artifacts = artifacts
    }

    /// The senders of the records Nuphos leaves in a chat: an answer to a
    /// question, and a change of owner when the owner leaves.
    static let records: Set<String> = ["nuphos:decision", "nuphos:chat"]

    /// What a reply to this post quotes until the chat stores its own snapshot.
    var asReply: ChannelReply {
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        return ChannelReply(id: id, authorName: name, text: words.isEmpty ? String(localized: "File") : words)
    }

    func isMine(viewerId: String?) -> Bool { !isAgent && senderId == viewerId }
}

/// What a chat's transcript shows, in the order it happened.
enum ChannelItem: Equatable, Sendable {
    /// `first` starts a run: it carries the avatar and the name.
    case post(ChannelPost, first: Bool)
    /// A centered time above a post that follows a pause.
    case time(Date)
    /// A line from the chat itself: its loop guard paused agents.
    case paused(String)
    /// "Yuanlin answered: Question → answer": the record an answer to a question left before answers were posts.
    case record(String)
    /// "Answered in Inbox", under the last answer of a question card.
    case answeredInInbox(ChannelPost)
    /// A question's saved secret, on one line.
    case submitted(SubmittedAnswer)
    /// Agents in a turn right now, or a 1:1 Bot's compact fallback working line.
    case typing([ChannelAgent], fallback: Bool = false)
    /// In a Bot's chat: a question the Bot or an agent under it waits on (#1848).
    case question(BotQuestion)
    /// The bubble an answered question leaves where it was asked.
    case answeredQuestion(String)
    /// In a Bot's chat: an artifact or chart the Bot made in its own conversation, for a viewer who may open it.
    case card(ToolCard)
    /// Quiet indicator while live voice call messages stay deferred until the call ends.
    case voiceTranscriptHeld
}

extension ChannelPost {
    /// The posts still on their way: the chat has not returned them yet.
    static func stillSending(stored: [ChannelPost], sending: [ChannelPost]) -> [ChannelPost] {
        let ids = Set(stored.map(\.id))
        return sending.filter { !ids.contains($0.id) }
    }

    /// Posts, the loop guard's lines and the typing bubble, as rows. `submitted`, answers given here
    /// that the chat has not returned yet, stand in for their posts.
    static func items(posts: [ChannelPost], events: [AgentConversationDetail.TimelineEvent],
                      typing: [ChannelAgent], questions: [BotQuestion] = [], answered: [BotQuestion] = [],
                      cards: [(at: Date, card: ToolCard)] = [],
                      submitted: [SubmittedAnswer] = [], viewerId: String? = nil,
                      fallback: ChannelAgent? = nil) -> [(id: String, item: ChannelItem)] {
        var rows: [(at: Date, id: String, item: ChannelItem)] = []
        var previous: Date?
        for (index, post) in posts.enumerated() {
            // A post on its way is the newest, whatever the clocks say. Its time
            // shows at once, so the chat returning it adds no row above it.
            let at = post.sending ? Date.distantFuture : post.sentAt ?? Date.distantPast
            let timed = ChatTime.showsTimestamp(post.sentAt, after: previous)
            if timed, let sentAt = post.sentAt { rows.append((at: at, id: "time.\(post.id)", item: ChannelItem.time(sentAt))) }
            previous = post.sentAt ?? previous
            if post.isRecord {
                rows.append((at: at, id: "record.\(post.id)", item: ChannelItem.record(post.text)))
                continue
            }
            let first = timed || index == 0 || posts[index - 1].senderId != post.senderId
            rows.append((at: at, id: "post.\(post.id)", item: ChannelItem.post(post, first: first)))
            if let request = post.inboxRequest, index == posts.count - 1 || posts[index + 1].inboxRequest != request {
                rows.append((at: at, id: "answered.\(post.id)", item: ChannelItem.answeredInInbox(post)))
            }
        }
        let recorded = Set(posts.compactMap { $0.chatRequest ?? $0.inboxRequest })
        for answer in submitted where !recorded.contains(answer.id) {
            let at = answer.at ?? .distantPast
            if answer.note != nil { rows.append((at: at, id: "submitted.\(answer.id)", item: ChannelItem.submitted(answer))) }
            for (index, reply) in answer.replies(by: viewerId ?? "").enumerated() {
                rows.append((at: at, id: "post.\(reply.id)", item: ChannelItem.post(reply, first: index == 0)))
            }
        }
        for event in events where event.kind == "agents_paused" {
            rows.append((at: event.at, id: "paused.\(event.at.timeIntervalSince1970)", item: ChannelItem.paused(event.text)))
        }
        // A question sits where it was asked, as on the desktop.
        // Once answered, one bubble a card: from the answer given here until the chat's records say it.
        var resolved: [String: (at: Date, question: String)] = [:]
        for question in answered {
            resolved[question.request.id] = (question.request.askedAt.flatMap(NuphosAPI.parseDate) ?? .distantPast,
                                             question.request.question)
        }
        for card in posts.compactMap(\.askedCard) { resolved[card.requestId] = (card.at, card.question) }
        for question in questions where resolved[question.request.id] == nil {
            let at = question.request.askedAt.flatMap(NuphosAPI.parseDate) ?? .distantPast
            rows.append((at: at, id: "question.\(question.id)", item: ChannelItem.question(question)))
        }
        for (request, card) in resolved.sorted(by: { $0.key < $1.key }) {
            let title = AgentConversation.DecisionQuestion(question: card.question).asked.title
            rows.append((at: card.at, id: "resolved.\(request)", item: ChannelItem.answeredQuestion(title)))
        }
        // A post that carries a call shows it once, under its own words.
        let carried = Set(posts.flatMap { $0.artifacts.map(\.id) })
        for (at, card) in cards where !carried.contains(card.id) { rows.append((at: at, id: "card.\(card.id)", item: ChannelItem.card(card))) }
        // Stable: posts keep their order where their times tie.
        var sorted: [(id: String, item: ChannelItem)] = rows.enumerated().sorted { a, b in
            a.element.at == b.element.at ? a.offset < b.offset : a.element.at < b.element.at
        }.map { (id: $0.element.id, item: $0.element.item) }
        if !typing.isEmpty { sorted.append((id: "typing", item: ChannelItem.typing(typing))) }
        else if let fallback { sorted.append((id: "typing", item: ChannelItem.typing([fallback], fallback: true))) }
        return sorted
    }
}

/// What leaving a group chat does, as the server decides it: the owner's chat
/// passes to whoever joined first, and the last one out archives it.
enum ChannelLeave: Equatable {
    case archives, handsOver(to: String), leaves

    /// `people` in the server's order: the owner, then by when each joined.
    init(people: [(id: String, name: String, isOwner: Bool)], viewerId: String?) {
        if people.count <= 1 { self = .archives }
        else if people.first(where: \.isOwner)?.id == viewerId, let next = people.first(where: { !$0.isOwner }) { self = .handsOver(to: next.name) }
        else { self = .leaves }
    }
}

extension [AgentConversation] {
    /// The viewer's own Bots not in the chat yet; teammates' public ones are `teammateBots`.
    func addable(to agents: [ChannelAgent]) -> [AgentConversation] {
        let here = Set(agents.map(\.sessionId))
        return filter { $0.isBot && !here.contains($0.sessionId) }
    }
}

/// A teammate and their Bots (`GET /agent/team-directory`).
struct TeamDirectoryMember: Decodable, Equatable, Sendable {
    struct Bot: Decodable, Equatable, Sendable {
        let sessionId: String
        let name: String
        let avatar: String?
        let `public`: Bool
    }

    let id: String
    let name: String
    let email: String
    let bots: [Bot]
}

/// A teammate's public Bot, which anyone on the team may add to a chat.
struct TeammateBot: Equatable, Identifiable, Sendable {
    let id: String
    /// Named with its owner, as on Desktop: "Atlas · Riley Chen".
    let name: String
    /// Its owner's, to search by and not shown.
    let email: String
}

extension [TeamDirectoryMember] {
    /// Teammates' public Bots not in the chat yet, as Desktop's `teammateBots`. A private Bot is never listed.
    func teammateBots(viewerId: String?, notIn agents: [ChannelAgent]) -> [TeammateBot] {
        guard let viewerId else { return [] }
        let here = Set(agents.map(\.sessionId))
        return filter { $0.id != viewerId }.flatMap { member in
            member.bots.filter { $0.public && !here.contains($0.sessionId) }
                .map { TeammateBot(id: $0.sessionId, name: "\($0.name) · \(member.name)", email: member.email) }
        }
    }
}
