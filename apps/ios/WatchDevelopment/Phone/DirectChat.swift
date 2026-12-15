import Foundation

// Phone-only contract for one selected chat. No account information,
// session IDs, attachments, approval data or run instructions on the watch.
struct DirectChat: Decodable {
    struct Face: Decodable {
        struct Agent: Decodable { let avatar: String?; let avatarBackground: String? }
        let id, name: String
        let avatarURL: String?
        let agent: Agent?
    }
    struct Message: Decodable {
        struct Part: Decodable {
            let type: String?
            let text: String?
            let kind: String?
            // A posted card is a reference. Only the fresh Inbox may supply the question.
            var pointsToQuestion: Bool { type == "entity-ref" && kind == "decision" }
            enum CodingKeys: String, CodingKey { case type, text, kind }
            init(from decoder: Decoder) throws {
                let values = try decoder.container(keyedBy: CodingKeys.self)
                type = try? values.decode(String.self, forKey: .type)
                kind = try? values.decode(String.self, forKey: .kind)
                text = type == "text" ? try? values.decode(String.self, forKey: .text) : nil
            }
        }
        struct Metadata: Decodable {
            struct Sender: Decodable { let type, id, displayName: String? }
            let version: Int?
            let requestId: String?
            let answeredIn: String?
            let answeredCard: PresenceMarker?
            let sender: Sender?
        }
        let id: String
        let metadata: Metadata?
        let parts: [Part]?
        struct Stamp: Decodable {
            let date: Date?
            init(from decoder: Decoder) throws {
                let value = try decoder.singleValueContainer()
                guard let string = try? value.decode(String.self) else { date = nil; return }
                let format = ISO8601DateFormatter()
                format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                date = format.date(from: string) ?? ISO8601DateFormatter().date(from: string)
            }
        }
        let createdAt: Stamp?

        // Transfer only a generic location hint. No file names, tool input,
        // hidden reasoning, decision text, or action identifiers.
        var hint: WristPost.Hint? {
            let kinds = Set((parts ?? []).filter { !$0.pointsToQuestion }.map { $0.type ?? "unknown" })
            if !kinds.isDisjoint(with: ["request_user_decision", "data-question", "data-decision", "authorization-decision"]) { return .inbox }
            if !kinds.isDisjoint(with: ["file", "image", "data-attachment", "attachment", "transfer-upload"]) { return .attachment }
            return kinds.subtracting(["text", "reasoning", "step-start", "step-finish"]).isEmpty ? nil : .unsupported
        }
    }
    let sessionId, teamId, kind, archivedAt: String?
    let groupPhoto: String?
    let group, isOwner, readOnly: Bool?
    let faces: [Face]?
    let agentSessionIds: [String]?
    let messages: [Message]?
    let messagesFirstIndex: Int?
    struct Origin: Decodable { let linkedSlackThread: Bool?; let origin: String? }
    struct PresenceMarker: Decodable { init(from decoder: Decoder) throws {} }
    let external: PresenceMarker?
    let title: String?
    let activitySource: Origin?
    let userId: String?
    let participantIds: [String]?

    func groupName(in team: String, for account: String) -> String? {
        guard kind == "channel", group == true, teamId == team, archivedAt == nil,
              // Native POST /channels omits metadata.source, normalized to "unknown".
              external == nil, let activitySource, activitySource.linkedSlackThread == false,
              activitySource.origin == "nuphos" || activitySource.origin == "unknown",
              (isOwner == true && userId == account) || participantIds?.contains(account) == true,
              let title = title?.trimmingCharacters(in: .whitespacesAndNewlines),
              !title.isEmpty, title.utf8.count <= 512
        else { return nil }
        return title
    }

    var soleBot: Face? {
        guard kind == "channel", group != true, archivedAt == nil, isOwner == true, external == nil,
              activitySource?.linkedSlackThread != true,
              let faces, faces.count == 1, let bot = faces.first, bot.agent?.avatar?.isEmpty == false,
              !bot.id.isEmpty, !bot.name.isEmpty, agentSessionIds == nil || agentSessionIds == [bot.id]
        else { return nil }
        return bot
    }

    func belongs(to account: String, team: String) -> Bool {
        guard teamId == team, userId == nil || userId == account else { return false }
        return participantIds?.allSatisfy { $0 == account } ?? true
    }
}

struct DirectSelection: Equatable, Codable {
    enum Access: String, Codable { case read, send }
    enum Denied: Error { case changed, cannotPost, invalidText }
    struct Body: Encodable, Equatable {
        let id: String
        let text: String
    }

    // Replaced on every selection, permission change, or new sign-in. The watch
    // knows this identifier, never a server address or destination.
    let selection: UUID
    let team, account, channel, bot, name: String
    let avatar: String?
    // Prototype: the group photo, shrunk by the phone. See GroupThumbnail.
    var thumb: Data? = nil
    // Prototype: a group's member faces and the picture URLs the phone fetches for them.
    var members: [LiveFace]? = nil
    var memberURLs: [String]? = nil
    let access: Access
    let isGroup: Bool

    init?(group row: DirectChat, team: String, account: String, policy: GroupPolicy.Access) {
        guard policy != .off, !team.isEmpty, !account.isEmpty,
              let name = row.groupName(in: team, for: account),
              let channel = row.sessionId, UUID(uuidString: channel) != nil
        else { return nil }
        selection = UUID()
        self.team = team
        self.account = account
        self.channel = channel
        self.name = name
        avatar = nil
        thumb = GroupThumbnail.make(from: row.groupPhoto)
        if thumb == nil {
            // The Desktop rule: a group's own photo wins, else up to three member faces.
            var faces: [LiveFace] = [], urls: [String] = []
            for face in (row.faces ?? []).prefix(GroupIcon.slots.count) {
                if let agent = face.agent {
                    faces.append(LiveFace(name: face.name,
                                          avatar: agent.avatar.flatMap { LiveTarget.bundled.contains($0) ? $0 : nil },
                                          tint: agent.avatarBackground.flatMap { LiveFace.tints[$0] == nil ? nil : $0 }))
                    urls.append("")
                } else {
                    let link = face.avatarURL.flatMap { URL(string: $0) }.flatMap { $0.scheme == "https" ? $0.absoluteString : nil }
                    faces.append(LiveFace(name: face.name,
                                          photoTag: link.map { GroupThumbnail.tag(Data($0.utf8)) }))
                    urls.append(link ?? "")
                }
            }
            members = faces.isEmpty ? nil : faces
            memberURLs = faces.isEmpty ? nil : urls
        }
        bot = ""
        isGroup = true
        access = policy == .send && row.readOnly == false ? .send : .read
    }

    init?(row: DirectChat, team: String, account: String, access: Access) {
        guard !account.isEmpty, !team.isEmpty, row.belongs(to: account, team: team),
              let bot = row.soleBot, let channel = row.sessionId, UUID(uuidString: channel) != nil
        else { return nil }
        self.selection = UUID()
        self.team = team
        self.account = account
        self.channel = channel
        self.bot = bot.id
        self.isGroup = false
        self.name = bot.name
        self.avatar = bot.agent?.avatar
        self.access = row.readOnly == false ? access : .read
    }

    func check(_ detail: DirectChat, binding: UUID) throws {
        if isGroup {
            guard binding == selection, detail.sessionId == channel,
                  detail.groupName(in: team, for: account) == name else { throw Denied.changed }
            return
        }
        guard binding == selection, detail.belongs(to: account, team: team),
              detail.sessionId == channel, UUID(uuidString: channel) != nil,
              let face = detail.soleBot, face.id == bot, face.name == name else { throw Denied.changed }
    }

    func transcript(_ detail: DirectChat, binding: UUID) throws -> [WristPost] {
        try check(detail, binding: binding)
        return (detail.messages ?? []).compactMap { message in
            guard let sender = message.metadata?.sender else { return nil }
            let mine = sender.type == "user" && sender.id == account
            var byline: String?
            if isGroup {
                // Inbox answers can be serialized as plain text with a request
                // marker in metadata. They are outside the group text surface.
                guard let metadata = message.metadata, metadata.version == 1,
                      metadata.requestId == nil, metadata.answeredIn == nil, metadata.answeredCard == nil,
                      sender.type == "user" || sender.type == "agent", sender.id?.isEmpty == false else { return nil }
                if !mine {
                    let name = (sender.displayName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    byline = name.isEmpty ? (sender.type == "agent" ? "Bot" : String(localized: "Member")) : String(name.prefix(50))
                }
            } else {
                guard mine || (sender.type == "agent" && sender.id == bot) else { return nil }
            }
            let words = (message.parts ?? []).compactMap { $0.type == "text" ? $0.text : nil }
                .joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if isGroup {
                // Project plain messages only. Never forward a decision, an attachment
                // or action payload as a question in a shared conversation.
                guard !words.isEmpty, message.hint != .inbox,
                      !(message.parts ?? []).contains(where: { $0.pointsToQuestion })
                else { return nil }
                return WristPost(id: message.id, mine: mine, text: words, senderName: byline)
            }
            let hint = message.hint
            let carriesQuestion = !mine && (message.parts ?? []).contains(where: { $0.pointsToQuestion })
            guard !words.isEmpty || hint != nil || carriesQuestion else { return nil }
            return WristPost(id: message.id, mine: mine, text: words, hint: hint,
                             time: hint == nil ? nil : message.createdAt?.date,
                             requestsChoices: carriesQuestion ? true : nil)
        }
    }

    // A fresh membership check is required before each explicit Send. A retry
    // uses the same ID to match the channel's idempotent post contract.
    func post(_ detail: DirectChat, binding: UUID, draft: UUID, confirmed: Bool, text: String) throws -> Body {
        try check(detail, binding: binding)
        guard access == .send, detail.readOnly == false, confirmed else { throw Denied.cannotPost }
        let value = try clean(text)
        guard value == text else { throw Denied.invalidText }
        return Body(id: draft.uuidString.lowercased(), text: value)
    }
}
