import Foundation
import os

/// A member a chat's icon shows: a person, or an agent by its session
/// (`ChannelFace` in the desktop's `api/agent-types.ts`).
struct ChatFace: Codable, Equatable, Hashable, Sendable {
    struct Agent: Codable, Equatable, Hashable, Sendable {
        let avatar: String?
        /// The tint its face sits on, e.g. `sky`; nil for none (#3504).
        var avatarBackground: String? = nil
        let provider: String?
    }

    let id: String
    let name: String
    let avatarURL: String?
    let agent: Agent?
}

/// A group chat's photo as the backend sends it: the base64 of a small WebP (`groupPhotoSrc` on Desktop).
enum GroupPhoto {
    /// The image's bytes, or nil for anything that is not such a photo.
    static func data(_ photo: String?) -> Data? {
        guard let photo, photo.count <= 64_000,
              photo.range(of: "^[A-Za-z0-9+/]+={0,2}$", options: .regularExpression) != nil else { return nil }
        return Data(base64Encoded: photo)
    }
}

extension [ChatFace] {
    /// The Bot a chat with these faces is the 1:1 of: its one other member is an agent with a face.
    var botId: String? { count == 1 && self[0].agent?.avatar != nil ? self[0].id : nil }
}

/// One row of `GET /agent/conversations` (`AgentConversation` in the
/// desktop's `api/agent-types.ts`). Fields the list and detail screens read;
/// the backend passes through more and we ignore it.
struct AgentConversation: Codable, Identifiable, Equatable, Hashable, Sendable {
    struct Owner: Codable, Equatable, Hashable, Sendable {
        let id: String
        let name: String?
        let email: String?
        let avatarURL: String?
        let deactivated: Bool?

        var displayName: String {
            if let name, !name.isEmpty { return name }
            if let email, !email.isEmpty { return email }
            return String(localized: "User")
        }
    }

    struct TokenUsage: Codable, Equatable, Hashable, Sendable {
        let costUsd: Double?
    }

    struct ActivitySource: Codable, Equatable, Hashable, Sendable {
        let origin: String
        let linkedSlackThread: Bool?
    }

    /// A reply running right now, on any client.
    struct ActiveRun: Codable, Equatable, Hashable, Sendable {
        let streamId: String
        let startedAt: String?
    }

    /// A chat's newest post, as its row previews it. `from` names the sender;
    /// `mine` says the viewer sent it.
    struct LastMessage: Codable, Equatable, Hashable, Sendable {
        let text: String
        let from: String?
        var mine: Bool? = nil
    }

    /// A `request_user_decision` still waiting on the owner. List rows carry
    /// only the open ones.
    struct InputRequest: Codable, Equatable, Hashable, Sendable {
        let id: String
        let category: String?
        let question: String
        let options: [String]?
        /// ISO time it was asked.
        let askedAt: String?
        /// Markdown the agent wrote to decide from: context, findings, links, risks.
        var body: String? = nil
        /// Transfer groups the agent attached to decide from, shown as file cards under the body.
        var files: [String]? = nil
        /// The plan an approval decides: answered with its Approve or Reject, never in words.
        var planId: String? = nil
        /// An integration question's providers (any access answers it), or the exact credentials it names.
        var providers: [String]? = nil
        var credentials: [CredentialRef]? = nil
        /// The secret a credential question asks for: answered with the secure input card.
        var secretName: String? = nil
        /// A web form's details asked together in that card, and the site they are entered on.
        var fields: [FormField]? = nil
        var site: String? = nil
        /// A secret sealed for a connector: its answer is a handle, not a file.
        var forConnector: Bool? = nil
        /// Any number of `options` may be picked.
        var multiSelect: Bool? = nil
        /// Related questions answered together; `question` is their headline.
        var questions: [DecisionQuestion]? = nil
        /// ISO time its owner snoozed it until: out of their Inbox till then, still answerable where it was asked.
        var snoozedUntil: String? = nil
        /// The desktop a `computer` question hands over: answered with I'm done or Skip, beside it live.
        var desktop: ComputerDesktop? = nil
    }

    /// The Box display a `computer` question hands over, and the title its card shows.
    struct ComputerDesktop: Codable, Equatable, Hashable, Sendable {
        let deviceId: String
        let display: Int
        let title: String
    }

    /// One input of a card that asks for a web form's details: its file name and what the person reads.
    struct FormField: Codable, Equatable, Hashable, Sendable {
        let name: String
        let label: String
    }

    /// One question of a card that asks several, with its own choices.
    struct DecisionQuestion: Codable, Equatable, Hashable, Sendable {
        let question: String
        var options: [String]? = nil
        var multiSelect: Bool? = nil
    }

    /// A credential an integration question names: `{provider: "personal", id: "github"}` is the member's own.
    struct CredentialRef: Codable, Equatable, Hashable, Sendable {
        let provider: String
        let id: String
    }

    let sessionId: String
    let teamId: String?
    let title: String
    let firstMessage: String
    let messageCount: Int
    let createdAt: Date
    /// Sort key and pagination cursor.
    let lastActiveAt: Date
    let owner: Owner?
    let isOwner: Bool?
    let readOnly: Bool?
    /// The owner, or a teammate invited to manage it: may switch the mode and
    /// the agent, and archive it.
    let canManage: Bool
    /// The owner archives it for everyone; someone else in a Task, for themselves.
    let canArchive: Bool
    let tokenUsage: TokenUsage?
    let activitySource: ActivitySource?
    /// `nuphos` | `claude-code` | `codex` | `grok` | `antigravity` | `opencode` | `dsh`.
    let agentRuntime: String?
    let runtimeId: String?
    let runtimeLabel: String?
    let activeRun: ActiveRun?
    let runtimeState: JSONValue?
    /// Owner-only read state, shared by all of the owner's devices.
    let activitySeq: Int?
    let readSeq: Int?
    /// The conversation that opened this one as a thread; the Agent page
    /// nests it there. Cleared when the owner unlinks it.
    var parentSessionId: String?
    /// Whether this user gets the chat's push notifications. Nil from a
    /// backend that predates watching, which hides the toggle.
    var watching: Bool?
    /// `channel` for a chat where people and agents talk; nil for an agent.
    var kind: String?
    /// Started as a group chat: never a Bot's 1:1 chat, even with one Bot in it.
    var group: Bool?
    /// A chat's icon: up to two members other than the viewer, whoever spoke last first.
    var faces: [ChatFace]?
    /// A group chat's own photo, base64 WebP, which its icon shows in place of the faces.
    var groupPhoto: String?
    /// A Bot's: whether it can reply now, as a chat's member list shows it.
    var presence: BotPresence? = nil
    /// The folder a Task works in; Tasks group under it as projects, as on Desktop.
    var workspace: Workspace?
    struct Workspace: Codable, Equatable, Hashable, Sendable { var path: String? }
    /// A Bot's face, e.g. `05-rembrandt`; nil for a Task (#1691).
    var avatar: String?
    /// The tint a Bot's face sits on, e.g. `sky`; nil for none (#3504).
    var avatarBackground: String?
    /// Absent when the chat has no post yet, or from an older backend.
    var lastMessage: LastMessage?
    /// Open questions, oldest first; absent when there are none.
    var inputRequests: [InputRequest]?
    var botOnboarding: String?
    /// A Bot's standing instructions, in full; its owner rewrites them in Edit Bot.
    var instructions: String?

    var id: String { sessionId }

    var isChannel: Bool { kind == "channel" }

    /// An agent with a face: a Bot, talked to in its 1:1 chat (#1691).
    var isBot: Bool { avatar != nil && !isChannel }

    /// The Bot this chat is the 1:1 of: its one other member is an agent with a face.
    var botId: String? { isChannel && group != true ? faces?.botId : nil }

    /// The list's preview line. Only a chat with more than one other member
    /// names who posted: in a 1:1 the row already is the sender.
    var previewLine: String? {
        guard let last = lastMessage else { return nil }
        guard let from = last.from, (faces?.count ?? 0) > 1 else { return last.text }
        return "\(from): \(last.text)"
    }

    /// The Bot of this 1:1 chat is in a turn that answers it: the chat's typing
    /// dots, which its list row shows in place of the newest post.
    func botTyping(in observations: RuntimeObservations, team: String) -> Bool {
        guard let botId else { return false }
        return observations.value(team: team, session: botId)?.typing(in: sessionId) == true
    }

    var isNativeRuntime: Bool { agentRuntime != nil && agentRuntime != "nuphos" }

    /// `title || firstMessage || 'New Group Chat'` for a chat, `'Untitled task'`
    /// for a Task — titles are often empty on fresh conversations.
    var displayTitle: String {
        if !title.isEmpty { return title }
        if !firstMessage.isEmpty { return firstMessage }
        return isChannel ? String(localized: "New Group Chat") : String(localized: "Untitled task")
    }

    /// A project row on Tasks, which stands for a folder rather than a conversation.
    var isProject: Bool { sessionId.hasPrefix(ConversationNesting.projectPrefix) }

    /// An open question waits on the viewer, unless its owner snoozed it until a time still to come;
    /// a Bot's own setup preferences don't count while it is being set up.
    var isWaiting: Bool { waiting(at: .now) }

    /// `isWaiting` at `now`: a snoozed question stays open where it was asked, but waits on nobody till its time.
    func waiting(at now: Date) -> Bool {
        (inputRequests ?? []).contains {
            (!["pending", "active"].contains(botOnboarding ?? "") || $0.category != "preference") && !$0.isSnoozed(at: now)
        }
    }

    var ownsChat: Bool { isOwner == true && readOnly != true }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        teamId = try c.decodeIfPresent(String.self, forKey: .teamId)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        firstMessage = try c.decodeIfPresent(String.self, forKey: .firstMessage) ?? ""
        messageCount = try c.decodeIfPresent(Int.self, forKey: .messageCount) ?? 0
        createdAt = try c.decodeIfPresent(Date.self, forKey: .createdAt) ?? .distantPast
        lastActiveAt = try c.decodeIfPresent(Date.self, forKey: .lastActiveAt) ?? createdAt
        owner = try c.decodeIfPresent(Owner.self, forKey: .owner)
        isOwner = try c.decodeIfPresent(Bool.self, forKey: .isOwner)
        readOnly = try c.decodeIfPresent(Bool.self, forKey: .readOnly)
        canManage = try c.decodeIfPresent(Bool.self, forKey: .canManage) ?? (isOwner == true && readOnly != true)
        canArchive = try c.decodeIfPresent(Bool.self, forKey: .canArchive) ?? canManage
        tokenUsage = try c.decodeIfPresent(TokenUsage.self, forKey: .tokenUsage)
        activitySource = try c.decodeIfPresent(ActivitySource.self, forKey: .activitySource)
        agentRuntime = try c.decodeIfPresent(String.self, forKey: .agentRuntime)
        runtimeId = try c.decodeIfPresent(String.self, forKey: .runtimeId)
        runtimeLabel = try c.decodeIfPresent(String.self, forKey: .runtimeLabel)
        activeRun = try? c.decodeIfPresent(ActiveRun.self, forKey: .activeRun)
        runtimeState = try c.decodeIfPresent(JSONValue.self, forKey: .runtimeState)
        activitySeq = try? c.decodeIfPresent(Int.self, forKey: .activitySeq)
        readSeq = try? c.decodeIfPresent(Int.self, forKey: .readSeq)
        parentSessionId = try c.decodeIfPresent(String.self, forKey: .parentSessionId)
        watching = try? c.decodeIfPresent(Bool.self, forKey: .watching)
        kind = try? c.decodeIfPresent(String.self, forKey: .kind)
        group = try? c.decodeIfPresent(Bool.self, forKey: .group)
        faces = try? c.decodeIfPresent([ChatFace].self, forKey: .faces)
        groupPhoto = try? c.decodeIfPresent(String.self, forKey: .groupPhoto)
        workspace = try? c.decodeIfPresent(Workspace.self, forKey: .workspace)
        avatar = try? c.decodeIfPresent(String.self, forKey: .avatar)
        avatarBackground = try? c.decodeIfPresent(String.self, forKey: .avatarBackground)
        lastMessage = try? c.decodeIfPresent(LastMessage.self, forKey: .lastMessage)
        inputRequests = try? c.decodeIfPresent([InputRequest].self, forKey: .inputRequests)
        botOnboarding = try? c.decodeIfPresent(String.self, forKey: .botOnboarding)
        instructions = try? c.decodeIfPresent(String.self, forKey: .instructions)
        presence = try? c.decodeIfPresent(BotPresence.self, forKey: .presence)
    }

    init(
        sessionId: String, teamId: String? = nil, title: String, firstMessage: String = "",
        messageCount: Int, createdAt: Date, lastActiveAt: Date,
        owner: Owner? = nil, isOwner: Bool? = true, readOnly: Bool? = false,
        tokenUsage: TokenUsage? = nil, activitySource: ActivitySource? = nil,
        agentRuntime: String? = nil, runtimeId: String? = nil, runtimeLabel: String? = nil,
        activeRun: ActiveRun? = nil, runtimeState: JSONValue? = nil,
        activitySeq: Int? = nil, readSeq: Int? = nil, parentSessionId: String? = nil
    ) {
        self.sessionId = sessionId
        self.teamId = teamId
        self.title = title
        self.firstMessage = firstMessage
        self.messageCount = messageCount
        self.createdAt = createdAt
        self.lastActiveAt = lastActiveAt
        self.owner = owner
        self.isOwner = isOwner
        self.readOnly = readOnly
        canManage = isOwner == true && readOnly != true
        canArchive = canManage
        self.tokenUsage = tokenUsage
        self.activitySource = activitySource
        self.agentRuntime = agentRuntime
        self.runtimeId = runtimeId
        self.runtimeLabel = runtimeLabel
        self.activeRun = activeRun
        self.runtimeState = runtimeState
        self.activitySeq = activitySeq
        self.readSeq = readSeq
        self.parentSessionId = parentSessionId
    }
}

/// A pull request or Linear issue the agent linked to a conversation
/// (`GET /agent/conversations/:id/resources`).
struct SessionResource: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    /// `github` | `linear`.
    let provider: String
    let title: String
    let url: URL
    let state: String
    /// Linear's state type (`started`, `completed`, `canceled`, ...); absent for GitHub.
    var stateType: String? = nil
    let repository: String?
    let number: Int?

    /// What a chip has room for: `#165` for a pull request, or the identifier
    /// a Linear title starts with.
    var chip: String {
        if let number { return "#\(number)" }
        return title.split(separator: " ").first.map(String.init) ?? title
    }

    /// Merged or closed PRs and completed or canceled issues: worth knowing,
    /// no longer waiting on anyone.
    var isFinished: Bool {
        provider == "linear" ? stateType == "completed" || stateType == "canceled" : state == "merged" || state == "closed"
    }

    fileprivate var isMergedOrDone: Bool {
        provider == "linear" ? stateType == "completed" : state == "merged"
    }

    /// What the chip folding the finished links says, as on Desktop: `13 merged`
    /// (`2 done` when none is a PR), or `1 closed` when nothing merged.
    static func finishedLabel(_ finished: [SessionResource]) -> String {
        let merged = finished.filter(\.isMergedOrDone)
        if merged.isEmpty { return "\(finished.count) closed" }
        return "\(merged.count) \(merged.contains { $0.provider == "github" } ? "merged" : "done")"
    }
}

extension Array where Element == SessionResource {
    /// Open links first, in the order they were linked; finished ones after
    /// them, as on Desktop.
    var openFirst: (open: [SessionResource], finished: [SessionResource]) {
        (filter { !$0.isFinished }, filter(\.isFinished))
    }
}

struct AgentConversationsPage: Codable, Sendable {
    let conversations: [AgentConversation]
    /// The page's threads' parents that another page lists, so a thread nests
    /// under its parent before that page loads. Absent from older backends.
    var parents: [AgentConversation]? = nil
    let nextCursor: String?
    let hasMore: Bool

    /// What the list shows from this page: its rows, then their parents.
    var rows: [AgentConversation] {
        let ids = Set(conversations.map(\.sessionId))
        return conversations + (parents ?? []).filter { !ids.contains($0.sessionId) }
    }
}

/// A transcript message, or nil when it does not decode: one bad message
/// is skipped instead of failing the whole conversation (#1150).
private struct LossyMessage: Decodable {
    let message: ChatMessage?

    init(from decoder: Decoder) {
        do {
            message = try ChatMessage(from: decoder)
        } catch {
            message = nil
            Logger(subsystem: "ai.nuphos.ios", category: "chat").error("hid undecodable message: \(String(describing: error), privacy: .public)")
        }
    }
}

/// A page of a conversation's messages, oldest first, read back from its newest.
struct EarlierMessages: Decodable, Sendable {
    let messages: [ChatMessage]
    /// Where the page before this one ends; 0 when there is none.
    let firstIndex: Int

    private enum CodingKeys: String, CodingKey { case messages, firstIndex }

    init(from decoder: Decoder) throws {
        let page = try decoder.container(keyedBy: CodingKeys.self)
        messages = try page.decode([LossyMessage].self, forKey: .messages).compactMap(\.message)
        firstIndex = try page.decode(Int.self, forKey: .firstIndex)
    }
}

/// `GET /agent/conversations/:id?tail=` — the transcript tail plus what a
/// client needs to attach to a reply still in flight.
struct AgentConversationDetail: Decodable, Sendable {
    struct ActiveRun: Decodable, Equatable, Sendable {
        let streamId: String
        let startedAt: String?
    }

    /// Who joined, left or moved the session, already phrased by the backend.
    struct TimelineEvent: Decodable, Equatable, Sendable {
        let at: Date
        let text: String
        /// `agents_paused` when a chat's loop guard stopped its agents.
        var kind: String? = nil
    }

    let messages: [ChatMessage]
    /// Absolute index of `messages[0]`; > 0 means older messages exist.
    let messagesFirstIndex: Int?
    let activeRun: ActiveRun?
    let runtimeState: JSONValue?
    let owner: AgentConversation.Owner?
    let isOwner: Bool?
    let canManage: Bool?
    let canArchive: Bool?
    let readOnly: Bool?
    /// Whether Share is offered: never on a Bot or a Task an agent opened. Nil from an older server.
    let shareable: Bool?
    let title: String?
    /// The conversation's stored IAM choice (`AgentCredentialAccess`).
    let credentialAccess: JSONValue?
    /// A Task under a Bot (`credentialSource`): it uses that Bot's credentials,
    /// computers and permission mode, and has none of its own to change.
    let followsBot: Bool
    let agentRuntime: String?
    let runtimeId: String?
    let runtimeLabel: String?
    let archivedAt: Date?
    let activitySeq: Int?
    let readSeq: Int?
    let watching: Bool?
    let timelineEvents: [TimelineEvent]
    /// Answered questions whose agent has not run the answer yet, with the line their row shows.
    let waitingAnswers: [WaitingAnswer]
    struct WaitingAnswer: Decodable, Equatable, Sendable {
        let requestId: String
        let note: String
    }
    /// The runtime's guess at what the user will send next.
    let promptSuggestion: String?
    /// The Bot whose questions the backend asks in this chat, for its owner, named chat or not.
    let questionsBotId: String?
    /// `channel` for a chat; nil for an agent.
    let avatar: String?
    let kind: String?
    /// With `transcriptUpdatedAt`, what a chat's cheap probe compares to tell a new post.
    let messageCount: Int?
    let transcriptUpdatedAt: String?

    /// A chat's icon, as the list row carries it.
    let faces: [ChatFace]
    /// A group chat's own photo, as the list row carries it.
    let groupPhoto: String?
    /// Started as a group chat: never a Bot's 1:1 chat, even with one Bot in it.
    let group: Bool?

    var isChannel: Bool { kind == "channel" }

    /// The Bot this chat is the 1:1 of, as the list row's `botId` decides it.
    var botId: String? { group != true ? faces.botId : nil }

    /// What an open chat shows, as its probe reports it: a change means a full read. Its name and
    /// faces count too: an untitled Bot chat is named after the Bot, so renaming the Bot changes them without a post.
    /// So does a group's photo, which changes without a post too.
    struct ChannelRevision: Equatable {
        let transcriptUpdatedAt: String?
        let messageCount: Int?
        let title: String?
        let faces: [ChatFace]
        let groupPhoto: String?
    }

    var channelRevision: ChannelRevision {
        ChannelRevision(transcriptUpdatedAt: transcriptUpdatedAt, messageCount: messageCount, title: title, faces: faces, groupPhoto: groupPhoto)
    }

    private enum CodingKeys: String, CodingKey {
        case avatar, faces, groupPhoto, group, kind, messageCount, transcriptUpdatedAt, owner, isOwner, canManage, canArchive, messages, messagesFirstIndex, activeRun, runtimeState, readOnly, shareable, title, credentialAccess, credentialSource, agentRuntime, runtimeId, runtimeLabel, archivedAt, activitySeq, readSeq, watching, timelineEvents, waitingAnswers, promptSuggestion, questionsBotId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messagesFirstIndex = try c.decodeIfPresent(Int.self, forKey: .messagesFirstIndex)
        // Positions in this list are positions on the server, so a message that
        // can't be decoded keeps its place as a hidden placeholder.
        let first = messagesFirstIndex ?? 0
        messages = (try c.decodeIfPresent([LossyMessage].self, forKey: .messages) ?? []).enumerated().map { index, entry in
            entry.message ?? .unreadable(at: first + index)
        }
        activeRun = try? c.decodeIfPresent(ActiveRun.self, forKey: .activeRun)
        runtimeState = try c.decodeIfPresent(JSONValue.self, forKey: .runtimeState)
        owner = try? c.decodeIfPresent(AgentConversation.Owner.self, forKey: .owner)
        isOwner = try c.decodeIfPresent(Bool.self, forKey: .isOwner)
        canManage = try c.decodeIfPresent(Bool.self, forKey: .canManage)
        canArchive = try c.decodeIfPresent(Bool.self, forKey: .canArchive)
        readOnly = try c.decodeIfPresent(Bool.self, forKey: .readOnly)
        shareable = try? c.decodeIfPresent(Bool.self, forKey: .shareable)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        credentialAccess = try? c.decodeIfPresent(JSONValue.self, forKey: .credentialAccess)
        followsBot = c.contains(.credentialSource)
        agentRuntime = try c.decodeIfPresent(String.self, forKey: .agentRuntime)
        runtimeId = try c.decodeIfPresent(String.self, forKey: .runtimeId)
        runtimeLabel = try c.decodeIfPresent(String.self, forKey: .runtimeLabel)
        archivedAt = try? c.decodeIfPresent(Date.self, forKey: .archivedAt)
        activitySeq = try? c.decodeIfPresent(Int.self, forKey: .activitySeq)
        readSeq = try? c.decodeIfPresent(Int.self, forKey: .readSeq)
        watching = try? c.decodeIfPresent(Bool.self, forKey: .watching)
        timelineEvents = (try? c.decodeIfPresent([TimelineEvent].self, forKey: .timelineEvents)) ?? []
        waitingAnswers = (try? c.decodeIfPresent([WaitingAnswer].self, forKey: .waitingAnswers)) ?? []
        promptSuggestion = try? c.decodeIfPresent(String.self, forKey: .promptSuggestion)
        questionsBotId = try? c.decodeIfPresent(String.self, forKey: .questionsBotId)
        avatar = try? c.decodeIfPresent(String.self, forKey: .avatar)
        kind = try? c.decodeIfPresent(String.self, forKey: .kind)
        messageCount = try? c.decodeIfPresent(Int.self, forKey: .messageCount)
        faces = (try? c.decodeIfPresent([ChatFace].self, forKey: .faces)) ?? []
        groupPhoto = try? c.decodeIfPresent(String.self, forKey: .groupPhoto)
        group = try? c.decodeIfPresent(Bool.self, forKey: .group)
        transcriptUpdatedAt = try? c.decodeIfPresent(String.self, forKey: .transcriptUpdatedAt)
    }
}
