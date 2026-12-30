import Foundation

/// A transcript message in the AI SDK v6 `UIMessage` shape. The JSON
/// encoding of this type is exactly what `POST /agent/chat` and
/// `PUT …/transcript` expect, so parts keep the SDK's field names.
struct ChatMessage: Identifiable, Equatable, Sendable {
    /// Shared by composer size validation and the actual chat request.
    static let wireEncoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return encoder
    }()

    enum Role: String, Codable, Sendable { case user, assistant, system }

    var id: String
    var role: Role
    var parts: [ChatPart]
    var createdAt: Date?
    var metadata: JSONValue?
    /// Atlas extras carried through untouched.
    var turnOrigin: String?
    var stoppedByUser: Bool?
    var feedback: String?
    /// The emoji people and agents reacted with (#5471). The server owns them:
    /// read from it, never sent back.
    var reactions: [MessageReaction] = []
    /// Holds the place of a message that couldn't be decoded. It's never shown or sent, and never comes from the wire.
    var isUnreadable = false

    init(id: String = UUID().uuidString.lowercased(), role: Role, parts: [ChatPart], createdAt: Date? = .now) {
        self.id = id
        self.role = role
        self.parts = parts
        self.createdAt = createdAt
    }

    /// Unreadable, or with a sentence in place of a text this device could not decrypt.
    var isIncomplete: Bool {
        isUnreadable || (try? JSONEncoder().encode(parts)).map { $0.range(of: Data(TeamText.unreadable.utf8)) != nil } ?? false
    }

    /// The placeholder for an undecodable message at server position `position`.
    static func unreadable(at position: Int) -> ChatMessage {
        var message = ChatMessage(id: "unreadable-message-\(position)", role: .system, parts: [], createdAt: nil)
        message.isUnreadable = true
        return message
    }

    /// The suffix from the last user message on, with `baseIndex` pointing at
    /// it — the desktop's `windowTranscript`. It always starts after the last
    /// placeholder, so a message this app can't read is never sent.
    static func transcriptWindow(_ messages: [ChatMessage], base: Int, full: Bool) -> (messages: [ChatMessage], baseIndex: Int) {
        let lastUser = messages.lastIndex(where: { $0.role == .user }) ?? 0
        let from = full ? 0 : lastUser
        let start = max(from, (messages.lastIndex(where: \.isIncomplete) ?? -1) + 1)
        return (Array(messages[start...]), base + start)
    }

    struct Sender: Equatable, Sendable {
        let name: String
        let avatar: URL?

        /// Only avatar hosts the transcript trusts are loaded: Google's profile
        /// CDN, or a photo uploaded to the backend this app is signed in to.
        init(name: String, avatarURL raw: String, apiBase: URL = NuphosAPI.baseURL) {
            self.name = name
            avatar = URL(string: raw).flatMap { value -> URL? in
                guard raw.count <= 2048, value.user == nil, value.password == nil else { return nil }
                if Self.isUploaded(value, apiBase: apiBase) { return value }
                guard value.scheme == "https", value.port == nil,
                      ["lh3.googleusercontent.com", "lh4.googleusercontent.com", "lh5.googleusercontent.com", "lh6.googleusercontent.com"].contains(value.host ?? "") else { return nil }
                return value
            }
        }

        /// The sender named in message metadata, as the server attributes it.
        init?(metadata: JSONValue?) {
            guard metadata?["version"]?.numberValue == 1,
                  let name = metadata?["sender"]?["displayName"]?.stringValue, !name.isEmpty else { return nil }
            // An agent token's message: "Grok Bot · via Yuanlin Lin".
            let via = metadata?["source"]?.stringValue == "nuphos" ? metadata?["sender"]?["onBehalfOf"]?["displayName"]?.stringValue : nil
            let label = via.flatMap { $0.isEmpty ? nil : "\(name) · via \($0)" } ?? name
            self.init(name: label, avatarURL: metadata?["sender"]?["avatarURL"]?.stringValue ?? "")
        }

        private static func isUploaded(_ url: URL, apiBase: URL) -> Bool {
            guard url.scheme == apiBase.scheme, url.host == apiBase.host, url.port == apiBase.port,
                  url.query == nil, url.fragment == nil else { return false }
            return url.path.range(of: "^/avatars/[0-9a-f]{24}/[0-9a-f]{64}\\.webp$", options: .regularExpression) != nil
        }
    }

    var sender: Sender? { Sender(metadata: metadata) }

    /// A message another session (`agent.thread`) or a linked resource or
    /// trigger (`agent.resource`) delivered. It is written for the agent, so
    /// like the desktop's AgentEventMessage it is one line, not the user's bubble.
    struct Event: Equatable, Sendable {
        let name: String
        /// The runtime's or provider's mark; nil shows the name's initial.
        let logo: String?
        let text: String
        var agentId: String? = nil
        var runtime: String? = nil
        /// Set when this is a channel's wake-up notice (`channel-wake.ts`): its body is
        /// the agent's input, so only the channel is shown, as on the desktop.
        var channelId: String? = nil
        /// The newest post a channel's wake-up brought (`channel-newest-post.ts`); nil
        /// for a notice from before posts were carried, which keeps today's line.
        var post: Post? = nil

        struct Post: Equatable, Sendable {
            let id: String
            let sender: Sender
            /// Set for an agent's post: its avatar is the agent's face.
            let agentId: String?
            let runtime: String?
            /// Its first line, or its file's name; empty for an agent's files.
            let text: String
            /// How many other posts came with it.
            let more: Int

            init?(_ value: JSONValue?) {
                guard let id = value?["id"]?.stringValue, !id.isEmpty, let text = value?["text"]?.stringValue,
                      let more = value?["more"]?.numberValue,
                      let name = value?["sender"]?["displayName"]?.stringValue,
                      let senderId = value?["sender"]?["id"]?.stringValue else { return nil }
                self.id = id
                sender = Sender(name: name, avatarURL: value?["sender"]?["avatarURL"]?.stringValue ?? "")
                let agent = value?["sender"]?["type"]?.stringValue == "agent"
                agentId = agent ? senderId : nil
                runtime = agent ? value?["sender"]?["agentRuntime"]?.stringValue : nil
                self.text = text
                self.more = max(0, Int(more))
            }
        }
    }

    /// The sender id prefix of a channel's wake-up notice (`CHANNEL_SENDER_PREFIX`).
    static let channelSenderPrefix = "channel:"

    var event: Event? {
        let source = metadata?["source"]?.stringValue
        let expected = source == "agent.thread" ? "agent" : source == "agent.resource" ? "system" : nil
        guard let expected, metadata?["sender"]?["type"]?.stringValue == expected, let name = sender?.name else { return nil }
        let runtime = metadata?["sender"]?["agentRuntime"]?.stringValue.flatMap(RuntimeInstance.Provider.init(rawValue:))
        let id = metadata?["sender"]?["id"]?.stringValue?.lowercased() ?? ""
        let logo = source == "agent.thread"
            ? runtime.flatMap { RuntimeInstance.Provider.logo($0.rawValue) }
            : ["github", "linear"].contains(id) ? "logo-\(id)" : nil
        let senderId = metadata?["sender"]?["id"]?.stringValue ?? ""
        let channelId = source == "agent.resource" && senderId.hasPrefix(Self.channelSenderPrefix)
            ? String(senderId.dropFirst(Self.channelSenderPrefix.count)) : ""
        return Event(name: name, logo: logo, text: text.trimmingCharacters(in: .whitespacesAndNewlines),
                     agentId: source == "agent.thread" ? (metadata?["sourceSessionId"]?.stringValue ?? metadata?["sender"]?["id"]?.stringValue) : nil,
                     runtime: runtime?.rawValue,
                     channelId: channelId.isEmpty ? nil : channelId,
                     post: channelId.isEmpty ? nil : Event.Post(metadata?["channelPost"]))
    }

    var text: String {
        parts.compactMap { if case .text(let p) = $0 { return p.text }; return nil }.joined()
    }

    /// Upload instructions stay on the wire; the bubble shows the files themselves.
    var displayText: String {
        guard role == .user else { return text }
        return parts.compactMap { part -> String? in
            guard case .text(let value) = part, TransferUpload(part) == nil else { return nil }
            return value.text
        }.joined(separator: "\n\n")
    }

    /// The user's visible text, for the "New chat" title rule.
    static func user(_ text: String) -> ChatMessage {
        ChatMessage(role: .user, parts: [.text(.init(text: text, state: .done))])
    }

    /// What goes on the wire (`POST /agent/chat` and the transcript PUT):
    /// reasoning is never sent back, and Atlas-only bookkeeping parts
    /// (memory, transfer) stay local — same as the desktop's `toUiMessages`.
    var wireParts: [ChatPart] {
        parts.filter { part in
            switch part {
            case .reasoning: return false
            case .other(let v):
                let t = v["type"]?.stringValue ?? ""
                return !["memory-ingest", "memory-provenance", "transfer-download"].contains(t)
            default: return true
            }
        }
    }

    var forWire: ChatMessage {
        var copy = self
        copy.parts = wireParts
        return copy
    }

    /// Tools left mid-flight by a dropped connection cannot be sent back as
    /// history (`tool_use` without `tool_result` is rejected), so they are
    /// closed out as errors — the desktop's `finalizeIncompleteTools`.
    /// `approvalResponded` counts as mid-flight too: the user let the call
    /// through but its result never arrived, so the row would otherwise spin
    /// — and never show a time — for the rest of the conversation.
    mutating func finalizeIncompleteTools(errorText: String = String(localized: "Interrupted before the tool finished.")) {
        for i in parts.indices {
            if case .tool(var t) = parts[i],
               t.state == .inputStreaming || t.state == .inputAvailable || t.state == .approvalResponded {
                t.state = .outputError
                t.errorText = errorText
                t.completedAt = Date.now.timeIntervalSince1970 * 1000
                parts[i] = .tool(t)
            }
        }
    }

    /// A new user message implicitly denies whatever was still waiting for
    /// approval — `supersedePendingApprovals`.
    mutating func supersedePendingApprovals() {
        for i in parts.indices {
            if case .tool(var t) = parts[i], t.state == .approvalRequested {
                t.state = .approvalResponded
                t.approval?.approved = false
                parts[i] = .tool(t)
            }
        }
    }

    var hasRenderableContent: Bool {
        parts.contains { part in
            switch part {
            case .text(let p): return !p.text.isEmpty
            case .reasoning(let p): return !p.text.isEmpty
            case .tool: return true
            default: return false
            }
        }
    }
}

/// One part of a message. Cases mirror AI SDK part types; unknown types
/// are kept verbatim in `.other` so a transcript never loses data.
enum ChatPart: Equatable, Sendable {
    case text(TextPart)
    case reasoning(ReasoningPart)
    case tool(ToolPart)
    case stepStart
    case data(DataPart)
    case file(FilePart)
    case sourceURL(SourceURLPart)
    /// The server's note on a turn that died (cancel, timeout, runtime
    /// error); persisted in the transcript and streamed to attached clients.
    case turnInterrupted(TurnInterruptedPart)
    case other(JSONValue)

    enum StreamState: String, Codable, Sendable { case streaming, done }

    struct TextPart: Equatable, Sendable {
        var id: String?
        var text: String
        var state: StreamState?
        var providerMetadata: JSONValue?
    }

    struct ReasoningPart: Equatable, Sendable {
        var id: String?
        var text: String
        var state: StreamState?
        var providerMetadata: JSONValue?
        /// When streaming started/ended — for the "Thought for 12s" label.
        var startedAt: Date?
        var endedAt: Date?
    }

    struct ToolPart: Equatable, Sendable, Identifiable {
        var id: String { toolCallId }
        enum State: String, Codable, Sendable {
            case inputStreaming = "input-streaming"
            case inputAvailable = "input-available"
            case approvalRequested = "approval-requested"
            case approvalResponded = "approval-responded"
            case outputAvailable = "output-available"
            case outputError = "output-error"
            case outputDenied = "output-denied"
        }

        struct Approval: Equatable, Sendable {
            var id: String
            /// HMAC from the backend; must be echoed back untouched.
            var signature: String?
            var approved: Bool?
            var reason: String?
            var source: String?
        }

        var toolCallId: String
        var toolName: String
        /// `dynamic-tool` parts encode as `{type:"dynamic-tool", toolName}`;
        /// static ones as `{type:"tool-<name>"}`.
        var isDynamic: Bool
        var state: State
        var input: JSONValue?
        /// Raw streamed input text before it parses as JSON.
        var inputText: String = ""
        var output: JSONValue?
        var errorText: String?
        var providerExecuted: Bool?
        var approval: Approval?
        var callProviderMetadata: JSONValue?
        var title: String?
        /// Atlas `authorization-decision` frame for this call (allow /
        /// require_auth, reason, triggeredBy…). Stored, never interpreted
        /// by the backend.
        var authorization: JSONValue?
        /// Client-side timing, milliseconds since epoch like the desktop.
        var startedAt: Double?
        var completedAt: Double?

        /// `input.label` first — every Atlas tool carries one — then the
        /// usual fallbacks. `toolName` last: on the Claude Code runtime it is
        /// a display title that can be the command itself.
        var displayLabel: String {
            if let t = title, !t.isEmpty { return t }
            for key in ["label", "title", "description", "name", "query", "url", "path", "filePath", "file_path", "pattern", "command"] {
                if let v = input?[key]?.stringValue, !v.isEmpty { return v }
            }
            return toolName
        }

        /// What the call actually is, inferred from the input shape — the
        /// Claude Code runtime's `toolName` is a title, not a tool.
        enum Kind: String {
            case terminal, read, write, edit, search, fetch, todos, question, task, plan, skill, memory, chart, generic
        }

        /// One input of a secure card that asks for several: its file name and what the person reads.
        struct SecretField: Equatable {
            let name: String
            let label: String
        }

        /// A `request_user_decision` asking for a secret (category
        /// `credential` with a `secretName`): the secure input card. With
        /// `fields` and a `site` it asks for a website form's details
        /// together; fields it cannot read leave the one input for `secretName`.
        /// With `forConnector` its one value is sealed for a connector by the
        /// backend instead of written to a file.
        var secretRequest: (name: String, reason: String, fields: [SecretField]?, site: String?, forConnector: Bool)? {
            guard input?["category"]?.stringValue == "credential",
                  let name = input?["secretName"]?.stringValue, Self.isSecretName(name) else { return nil }
            let fields = Self.secretFields(input?["fields"], site: input?["site"])
            // Sealed for manage_connector only as the backend reads it: `true` and no `fields`.
            let forConnector = input?["fields"] == nil && input?["forConnector"]?.boolValue == true
            return (name, input?["question"]?.stringValue ?? "", fields, fields == nil ? nil : input?["site"]?.stringValue, forConnector)
        }

        private static func isSecretName(_ name: String) -> Bool {
            name.range(of: #"^[A-Za-z][A-Za-z0-9_]{0,63}$"#, options: .regularExpression) != nil
        }

        /// A site as the backend accepts it: a lowercase host name and, if not the default, a port.
        static func isSiteHost(_ site: String) -> Bool {
            guard site.count <= 253, site.range(of: #"^[a-z0-9.-]+(:[1-9][0-9]{0,4})?$"#, options: .regularExpression) != nil else { return false }
            let host = site.split(separator: ":", omittingEmptySubsequences: false)[0]
            let labels = host.split(separator: ".", omittingEmptySubsequences: false)
            return host == "localhost" || (labels.count > 1 && labels.allSatisfy {
                $0.range(of: #"^[a-z0-9]([a-z0-9-]*[a-z0-9])?$"#, options: .regularExpression) != nil
            })
        }

        /// The card's `fields`, only when they and its `site` are what the backend accepts.
        private static func secretFields(_ value: JSONValue?, site: JSONValue?) -> [SecretField]? {
            guard let items = value?.arrayValue, (1...6).contains(items.count),
                  let site = site?.stringValue, isSiteHost(site) else { return nil }
            let fields = items.compactMap { item -> SecretField? in
                guard let name = item["name"]?.stringValue, isSecretName(name),
                      let label = item["label"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty else { return nil }
                return SecretField(name: name, label: label)
            }
            guard fields.count == items.count, Set(fields.map { $0.name.lowercased() }).count == items.count else { return nil }
            return fields
        }

        /// The reply that answers a secret request, before the file's path; the desktop's text.
        static func secretSavedReply(_ name: String) -> String { "🔒 \(name) saved to " }

        /// The reply a card with several fields sends: it opens as a single secret's
        /// does, so every client reads it as saved, then names one file per field.
        static func secretFieldsSavedReply(_ name: String, saved: [(name: String, path: String)]) -> String {
            ([secretSavedReply(name) + "these files, one per field:"] + saved.map { "\($0.name): \($0.path)" }).joined(separator: "\n")
        }

        /// Native runtimes may name the call with its display label, so recognize the decision input.
        /// `kind` classifies it as a question for that reason.
        var isIntegrationRequest: Bool {
            input?["category"]?.stringValue == "integration" && input?["question"]?.stringValue != nil
        }

        /// A question Desktop draws as its question card, never as a tool row. The app answers
        /// it from the Inbox and the summary panel and shows the answer as its answered line, so
        /// the transcript draws nothing for the call. A secret keeps its card, an integration its
        /// connect actions, and a call that really failed its row.
        var isQuestionCard: Bool {
            toolName == "request_user_decision" && secretRequest == nil && input?["category"]?.stringValue != "integration"
                && !(input?["question"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                && !(state == .outputError && errorText != String(localized: "Interrupted before the tool finished."))
        }

        /// The providers an integration question asks for.
        var integrationProviders: [String]? {
            input?["providers"]?.arrayValue?.compactMap(\.stringValue)
        }

        /// The request id the decision's result names; the call id otherwise.
        var decisionRequestId: String {
            output?["requestId"]?.stringValue ?? toolCallId
        }

        var kind: Kind {
            let lower = toolName.lowercased()
            if secretRequest != nil { return .question }
            if ["plan_create", "database_change_propose"].contains(lower) { return .plan }
            if lower == "save_memory" || lower == "memory_get" { return .memory }
            if lower == "render_chart" { return .chart }
            if lower.hasPrefix("load skill") || lower == "skill" { return .skill }
            guard let input else { return lower == "terminal" ? .terminal : .generic }
            if input["command"]?.stringValue != nil { return .terminal }
            if input["file_path"]?.stringValue != nil {
                if input["content"] != nil { return .write }
                if input["old_string"] != nil || input["new_string"] != nil { return .edit }
                return .read
            }
            if input["pattern"]?.stringValue != nil { return .search }
            if input["url"]?.stringValue != nil { return .fetch }
            if input["todos"]?.arrayValue != nil { return .todos }
            if input["questions"]?.arrayValue != nil || lower == "request_user_decision" || isIntegrationRequest { return .question }
            if input["plan"]?.stringValue != nil { return .plan }
            if input["prompt"]?.stringValue != nil, input["description"]?.stringValue != nil { return .task }
            if input["query"]?.stringValue != nil { return .search }
            return .generic
        }

        var kindLabel: String {
            switch kind {
            case .terminal: String(localized: "Terminal")
            case .read: String(localized: "Read file")
            case .write: String(localized: "Write file")
            case .edit: String(localized: "Edit file")
            case .search: String(localized: "Search")
            case .fetch: String(localized: "Fetch")
            case .todos: String(localized: "To-dos")
            case .question: String(localized: "Question")
            case .task: String(localized: "Subtask")
            case .plan: String(localized: "Plan")
            case .skill: String(localized: "Skill")
            case .memory: String(localized: "Memory")
            case .chart: String(localized: "Chart")
            case .generic: toolName.count > 40 ? String(localized: "Tool") : toolName
            }
        }

        var systemImage: String {
            switch kind {
            case .terminal: "terminal"
            case .read: "doc.text"
            case .write: "doc.badge.plus"
            case .edit: "pencil.line"
            case .search: "magnifyingglass"
            case .fetch: "globe"
            case .todos: "checklist"
            case .question: "questionmark.circle"
            case .task: "person.2"
            case .plan: "list.clipboard"
            case .skill: "sparkles"
            case .memory: "brain"
            case .chart: "chart.xyaxis.line"
            case .generic: "wrench.and.screwdriver"
            }
        }

        /// Shell-style tools (`bash`, `local_exec`, the Claude Code runtime's
        /// `Terminal`) — anything carrying a `command` string.
        var isCommandTool: Bool { input?["command"]?.stringValue != nil }
        var command: String? { input?["command"]?.stringValue }

        var isFinished: Bool {
            switch state {
            case .outputAvailable, .outputError, .outputDenied: true
            default: false
            }
        }
    }

    struct DataPart: Equatable, Sendable {
        /// The `data-<name>` suffix.
        var name: String
        var id: String?
        var data: JSONValue
        var type: String { "data-\(name)" }
    }

    struct FilePart: Equatable, Sendable {
        var mediaType: String
        var filename: String?
        var url: String
    }

    struct SourceURLPart: Equatable, Sendable {
        var sourceId: String
        var url: String
        var title: String?
    }

    struct TurnInterruptedPart: Equatable, Sendable {
        enum Reason: String, Sendable { case cancelled, timeout, error }
        var id: String
        var reason: Reason
        var message: String
        var createdAt: String

        init(id: String, reason: String?, message: String, createdAt: String) {
            self.id = id
            self.reason = Reason(rawValue: reason ?? "") ?? .error
            self.message = message
            self.createdAt = createdAt
        }

        init?(json: JSONValue) {
            guard json["type"]?.stringValue == "turn-interrupted",
                  let id = json["id"]?.stringValue,
                  let message = json["message"]?.stringValue else { return nil }
            self.init(id: id, reason: json["reason"]?.stringValue, message: message,
                      createdAt: json["createdAt"]?.stringValue ?? ISO8601DateFormatter().string(from: .now))
        }
    }
}

// MARK: - Codable (AI SDK JSON shape)

extension ChatMessage: Codable {
    private enum CodingKeys: String, CodingKey {
        case id, role, parts, createdAt, metadata, turnOrigin, stoppedByUser, feedback, reactions
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decodeIfPresent(Role.self, forKey: .role) ?? .assistant
        parts = try c.decodeIfPresent([ChatPart].self, forKey: .parts) ?? []
        createdAt = try? c.decodeIfPresent(Date.self, forKey: .createdAt)
        metadata = try c.decodeIfPresent(JSONValue.self, forKey: .metadata)
        turnOrigin = try c.decodeIfPresent(String.self, forKey: .turnOrigin)
        stoppedByUser = try c.decodeIfPresent(Bool.self, forKey: .stoppedByUser)
        feedback = try c.decodeIfPresent(String.self, forKey: .feedback)
        let groups = (try? c.decode([JSONValue].self, forKey: .reactions)) ?? []
        reactions = groups.compactMap { MessageReaction.read($0) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(role, forKey: .role)
        try c.encode(parts, forKey: .parts)
        try c.encodeIfPresent(createdAt, forKey: .createdAt)
        try c.encodeIfPresent(metadata, forKey: .metadata)
        try c.encodeIfPresent(turnOrigin, forKey: .turnOrigin)
        try c.encodeIfPresent(stoppedByUser, forKey: .stoppedByUser)
        try c.encodeIfPresent(feedback, forKey: .feedback)
    }
}

extension ChatPart: Codable {
    init(from decoder: Decoder) throws {
        let raw = try JSONValue(from: decoder)
        self = ChatPart(json: raw)
    }

    func encode(to encoder: Encoder) throws {
        try json.encode(to: encoder)
    }

    /// Builds a part from its JSON; anything unrecognised is kept as-is.
    init(json: JSONValue) {
        guard let type = json["type"]?.stringValue else { self = .other(json); return }
        switch type {
        case "text":
            self = .text(.init(
                id: json["id"]?.stringValue,
                text: json["text"]?.stringValue ?? "",
                state: json["state"]?.stringValue.flatMap(StreamState.init),
                providerMetadata: json["providerMetadata"]
            ))
        case "reasoning":
            self = .reasoning(.init(
                id: json["id"]?.stringValue,
                text: json["text"]?.stringValue ?? "",
                state: json["state"]?.stringValue.flatMap(StreamState.init),
                providerMetadata: json["providerMetadata"],
                startedAt: json["startedAt"]?.numberValue.map { Date(timeIntervalSince1970: $0 / 1000) },
                endedAt: json["completedAt"]?.numberValue.map { Date(timeIntervalSince1970: $0 / 1000) }
            ))
        case "turn-interrupted":
            if let part = TurnInterruptedPart(json: json) { self = .turnInterrupted(part) } else { self = .other(json) }
        case "step-start":
            self = .stepStart
        case "file", "image":
            self = .file(.init(
                mediaType: json["mediaType"]?.stringValue ?? "",
                filename: json["filename"]?.stringValue ?? json["fileName"]?.stringValue,
                url: json["url"]?.stringValue ?? ""
            ))
        case "source-url":
            self = .sourceURL(.init(
                sourceId: json["sourceId"]?.stringValue ?? "",
                url: json["url"]?.stringValue ?? "",
                title: json["title"]?.stringValue
            ))
        case "dynamic-tool":
            self = .tool(Self.toolPart(json: json, name: json["toolName"]?.stringValue ?? "tool", dynamic: true))
        case "tool":
            // The backend's persisted form: `{type:"tool", toolName, …}`.
            self = .tool(Self.toolPart(json: json, name: json["toolName"]?.stringValue ?? "tool", dynamic: false))
        default:
            if type.hasPrefix("tool-") {
                self = .tool(Self.toolPart(json: json, name: String(type.dropFirst(5)), dynamic: false))
            } else if type.hasPrefix("data-") {
                self = .data(.init(name: String(type.dropFirst(5)), id: json["id"]?.stringValue, data: json["data"] ?? .null))
            } else {
                self = .other(json)
            }
        }
    }

    private static func toolPart(json: JSONValue, name: String, dynamic: Bool) -> ToolPart {
        var approval: ToolPart.Approval?
        if let a = json["approval"], let id = a["id"]?.stringValue {
            approval = .init(
                id: id, signature: a["signature"]?.stringValue, approved: a["approved"]?.boolValue,
                reason: a["reason"]?.stringValue, source: a["source"]?.stringValue
            )
        }
        var state = json["state"]?.stringValue.flatMap(ToolPart.State.init) ?? .inputAvailable
        if json["state"] == nil, json["output"] != nil { state = .outputAvailable }
        return ToolPart(
            toolCallId: json["toolCallId"]?.stringValue ?? "",
            toolName: name,
            isDynamic: dynamic,
            state: state,
            input: json["input"],
            output: json["output"],
            errorText: json["errorText"]?.stringValue,
            providerExecuted: json["providerExecuted"]?.boolValue,
            approval: approval,
            callProviderMetadata: json["callProviderMetadata"],
            title: json["title"]?.stringValue,
            authorization: json["authorization"],
            startedAt: json["startedAt"]?.numberValue,
            completedAt: json["completedAt"]?.numberValue
        )
    }

    var json: JSONValue {
        switch self {
        case .text(let p):
            var o: [String: JSONValue] = ["type": .string("text"), "text": .string(p.text)]
            if let s = p.state { o["state"] = .string(s.rawValue) }
            if let m = p.providerMetadata { o["providerMetadata"] = m }
            return .object(o)
        case .reasoning(let p):
            var o: [String: JSONValue] = ["type": .string("reasoning"), "text": .string(p.text)]
            if let s = p.state { o["state"] = .string(s.rawValue) }
            if let m = p.providerMetadata { o["providerMetadata"] = m }
            if let d = p.startedAt { o["startedAt"] = .number(d.timeIntervalSince1970 * 1000) }
            if let d = p.endedAt { o["completedAt"] = .number(d.timeIntervalSince1970 * 1000) }
            return .object(o)
        case .turnInterrupted(let p):
            return .object([
                "type": .string("turn-interrupted"), "id": .string(p.id), "reason": .string(p.reason.rawValue),
                "message": .string(p.message), "createdAt": .string(p.createdAt),
            ])
        case .stepStart:
            return .object(["type": .string("step-start")])
        case .file(let p):
            var o: [String: JSONValue] = ["type": .string("file"), "mediaType": .string(p.mediaType), "url": .string(p.url)]
            if let f = p.filename { o["filename"] = .string(f) }
            return .object(o)
        case .sourceURL(let p):
            var o: [String: JSONValue] = ["type": .string("source-url"), "sourceId": .string(p.sourceId), "url": .string(p.url)]
            if let t = p.title { o["title"] = .string(t) }
            return .object(o)
        case .data(let p):
            var o: [String: JSONValue] = ["type": .string(p.type), "data": p.data]
            if let id = p.id { o["id"] = .string(id) }
            return .object(o)
        case .tool(let p):
            var o: [String: JSONValue] = [
                "type": .string(p.isDynamic ? "dynamic-tool" : "tool-\(p.toolName)"),
                "toolCallId": .string(p.toolCallId),
                "state": .string(p.state.rawValue),
            ]
            if p.isDynamic { o["toolName"] = .string(p.toolName) }
            if let v = p.input { o["input"] = v }
            if let v = p.output { o["output"] = v }
            if let v = p.errorText { o["errorText"] = .string(v) }
            if let v = p.providerExecuted { o["providerExecuted"] = .bool(v) }
            if let v = p.callProviderMetadata { o["callProviderMetadata"] = v }
            if let v = p.title { o["title"] = .string(v) }
            if let a = p.approval {
                var ao: [String: JSONValue] = ["id": .string(a.id)]
                if let v = a.signature { ao["signature"] = .string(v) }
                if let b = a.approved { ao["approved"] = .bool(b) }
                if let r = a.reason { ao["reason"] = .string(r) }
                if let v = a.source { ao["source"] = .string(v) }
                o["approval"] = .object(ao)
            }
            if let v = p.authorization { o["authorization"] = v }
            if let v = p.startedAt { o["startedAt"] = .number(v) }
            if let v = p.completedAt { o["completedAt"] = .number(v) }
            return .object(o)
        case .other(let v):
            return v
        }
    }
}

/// Files the user uploaded to the transfer store before sending — the
/// desktop's `transfer-upload` part. It goes out as `data-attachment`; the
/// backend hands the files to the runtime and persists the bare part.
struct TransferUpload: Equatable, Sendable {
    struct File: Equatable, Sendable {
        var fileName: String
        var size: Int?
        /// Which of the message's own photos this file is a copy of: the message shows that one.
        var photo: Int?
    }

    var groupId: String
    var files: [File]

    init(groupId: String, files: [File]) {
        self.groupId = groupId
        self.files = files
    }

    /// Reads the sent (`data-attachment`) and persisted (bare) forms, and the
    /// built-in agent's pull instruction.
    init?(_ part: ChatPart) {
        let json: JSONValue
        switch part {
        case .data(let p) where p.name == "attachment": json = p.data
        case .other(let v): json = v
        case .text(let p):
            guard let parsed = Self(instruction: p.text) else { return nil }
            self = parsed
            return
        default: return nil
        }
        guard json["type"]?.stringValue == "transfer-upload", let groupId = json["groupId"]?.stringValue,
              (json["status"]?.stringValue ?? "ready") == "ready" else { return nil }
        self.groupId = groupId
        files = (json["files"]?.arrayValue ?? []).compactMap { file in
            file["fileName"]?.stringValue.map { File(fileName: $0, size: file["size"]?.numberValue.map { Int($0) }) }
        }
    }

    private init?(instruction raw: String) {
        guard raw.hasPrefix("[The user uploaded "), raw.hasSuffix("./uploads]"),
              let group = raw.range(of: "(transfer group "),
              let start = raw.range(of: "): ", range: group.upperBound..<raw.endIndex),
              let end = raw.range(of: ". To work with them, load the file-transfer skill", range: start.upperBound..<raw.endIndex) else { return nil }
        groupId = String(raw[group.upperBound..<start.lowerBound])
        files = raw[start.upperBound..<end.lowerBound].components(separatedBy: ", ").map { File(fileName: $0) }
    }

    /// The built-in agent pulls files itself; the bubble shows them instead.
    var instruction: String {
        "[The user uploaded \(files.count) file(s) to the Nuphos file-transfer store (transfer group \(groupId)): \(files.map(\.fileName).joined(separator: ", ")). To work with them, load the file-transfer skill and pull them into the sandbox: bash skills/file-transfer/scripts/transfer-pull.sh \"$TEAM\" \(groupId) ./uploads]"
    }

    var part: ChatPart {
        .data(.init(name: "attachment", data: .object([
            "type": .string("transfer-upload"),
            "groupId": .string(groupId),
            "status": .string("ready"),
            "files": .array(files.map { file in
                .object([
                    "fileName": .string(file.fileName),
                    "size": file.size.map { .number(Double($0)) } ?? .null,
                    "status": .string("ready"),
                ])
            }),
        ])))
    }
}

extension TransferUpload {
    /// The files the message does not show itself: what its card draws.
    var cardFiles: [File] { files.filter { $0.photo == nil } }
    /// Names of the group's files that the message shows itself, so its card leaves them out.
    var shownInline: [String] { files.filter { $0.photo != nil }.map(\.fileName) }
}

/// Names of the photos a message holds. Each stands for one uploaded file of that name.
struct PhotoNames {
    private var left: [String?]

    init(_ names: [String?]) { left = names.map { $0?.trimmingCharacters(in: .whitespacesAndNewlines) } }

    /// Which photo the file is, if one of its name is left.
    mutating func take(_ fileName: String) -> Int? {
        guard let index = left.firstIndex(of: fileName.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        left[index] = nil
        return index
    }
}

extension AttachmentRefs {
    /// A sent message's own photos and its uploads.
    init(photos: Int, transfers: [TransferUpload]) {
        self.init(inlineImages: photos, uploads: transfers.map { $0.files.map { ($0.fileName, $0.photo) } })
    }
}
