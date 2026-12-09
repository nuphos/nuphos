import Foundation

/// An `@` in the composer that picks one of the viewer's other sessions or
/// devices. A session reads as `@Title` and is sent as its link — what desktop
/// sends for the same mention — so the agent can read that conversation; a
/// device becomes `@Label` and is turned on for the session, so the agent may
/// run on it.
enum SessionMention {
    /// The `@query` the draft ends with, or nil. As on desktop, an `@` only
    /// starts a mention at the start of a line or after whitespace, so an
    /// email address being typed never opens the picker.
    static func query(in text: String) -> String? {
        guard let at = text.lastIndex(of: "@") else { return nil }
        let query = text[text.index(after: at)...]
        guard query.count <= 40, !query.contains(where: \.isWhitespace) else { return nil }
        if at > text.startIndex, !text[text.index(before: at)].isWhitespace { return nil }
        return String(query)
    }

    /// The draft with its trailing `@query` replaced by `replacement`.
    static func insert(_ replacement: String, into text: String) -> String {
        guard let at = text.lastIndex(of: "@") else { return text }
        return String(text[..<at]) + replacement + " "
    }

    /// The draft as it is sent: each picked `@Title` becomes the link it stands for.
    static func expand(_ text: String, links: [String: URL]) -> String {
        links.keys.sorted { $0.count > $1.count }.reduce(text) { text, name in
            text.replacingOccurrences(of: name, with: links[name]!.absoluteString)
        }
    }

    /// A message as it reads: a bare link to a conversation the viewer knows
    /// shows as its `@Title`, still a link, as desktop shows it as a chip.
    static func named(_ text: String, title: (String) -> String?) -> String {
        // A link already in markdown, `[label](link)` or `<link>`, keeps its own text.
        text.replacing(#/(^|[^(\[<])(https://nuphos\.ai/teams/[^\s/]+/agent/[A-Za-z0-9_-]+)/#.anchorsMatchLineEndings()) { match in
            let (whole, before, link) = match.output
            guard let url = URL(string: String(link)), let session = SessionLink.target(in: url),
                  let name = title(session.sessionId), !name.isEmpty else { return String(whole) }
            let label = name.replacingOccurrences(of: "[", with: "\\[").replacingOccurrences(of: "]", with: "\\]")
            return "\(before)[@\(label)](\(link))"
        }
    }

    /// The sessions whose title or first message answers the query, newest first, as desktop matches them.
    static func sessions(_ rows: [any MentionTarget], matching query: String) -> [any MentionTarget] {
        Array(rows.filter { matches($0.title, query) || matches($0.firstMessage, query) }.prefix(5))
    }

    /// What an `@` in a chat offers, as desktop (#6254): the chat's own agents first,
    /// whoever's they are, then the viewer's sessions not among them, none of them
    /// `excluded`; nil until the viewer's are listed, so the list never opens part-filled.
    static func offered(_ agents: [ChannelAgent], then mine: [AgentConversation]?,
                        excluding excluded: String?) -> [any MentionTarget]? {
        guard let mine else { return nil }
        let own = agents.filter { $0.sessionId != excluded }
        let others = mine.filter { row in row.sessionId != excluded && !own.contains { $0.sessionId == row.sessionId } }
        return own as [any MentionTarget] + others
    }

    /// The link a picked session is sent as: none for the chat's own agent, which goes
    /// as its `@Name` as on desktop; any other Bot or Task's own link.
    static func link(for target: any MentionTarget, in source: MentionSource) -> URL? {
        guard !source.chatAgentIds.contains(target.sessionId) else { return nil }
        return SessionLink.url(teamId: target.teamId ?? source.teamId, sessionId: target.sessionId)
    }

    /// Whether a device's label answers the query, as desktop matches it.
    static func matches(_ label: String, _ query: String) -> Bool {
        query.isEmpty || label.localizedCaseInsensitiveContains(query)
    }
}

/// What an `@` in the composer offers: the viewer's devices and other sessions.
struct MentionSource {
    let teamId: String
    var devices: [CredentialCatalog.Item] = []
    /// Turns a mentioned device on for the session.
    var pickDevice: @MainActor (CredentialCatalog.Item) -> Void = { _ in }
    /// Every Bot and Task it may offer, listed before the `@`; nil until then.
    var sessions: [any MentionTarget]?
    /// The chat's own agents, picked by name rather than sent as links; none outside a chat.
    var chatAgentIds: Set<String> = []
    /// Lists the sessions (and devices) again, in the background as the composer appears.
    var refresh: @MainActor () async -> Void = {}
}

/// What the `@` list reads of a session it offers: a Bot or Task the viewer lists,
/// or one of a group chat's own agents, whoever's it is.
protocol MentionTarget {
    var sessionId: String { get }
    /// Its team; nil for the composer's own.
    var teamId: String? { get }
    var title: String { get }
    var firstMessage: String { get }
    var displayTitle: String { get }
    var agentRuntime: String? { get }
}

extension AgentConversation: MentionTarget {}

extension ChannelAgent: MentionTarget {
    var teamId: String? { nil }
    var firstMessage: String { "" }
    var displayTitle: String { title.isEmpty ? String(localized: "Untitled task") : title }
    var agentRuntime: String? { provider }
}
