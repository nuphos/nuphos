import Foundation

/// The widget lists the Bots itself (#6057): a force-quit app and a push without an alert
/// never write the snapshot. The rule is the Bots page's, from what the lists carry:
/// unread is the server's read receipt, and a question waits on the Bot or a thread it dispatched.
enum BotWidgetFeed {
    /// The fields of a list row the widget needs; `AgentConversation` decodes the same keys.
    struct Row: Decodable {
        struct Face: Decodable {
            struct Agent: Decodable { let avatar: String? }
            let id: String
            let agent: Agent?
        }
        struct LastMessage: Decodable { let text: String; let mine: Bool? }
        struct Question: Decodable { let category: String?; let snoozedUntil: Date? }
        struct Run: Decodable {}

        let sessionId: String
        let teamId: String?
        let title: String?
        let firstMessage: String?
        let kind: String?
        let group: Bool?
        let faces: [Face]?
        let avatar: String?
        let avatarBackground: String?
        let agentRuntime: String?
        let lastActiveAt: Date?
        let lastMessage: LastMessage?
        let inputRequests: [Question]?
        let botOnboarding: String?
        let activeRun: Run?
        let activitySeq: Int?
        let readSeq: Int?
        let parentSessionId: String?

        var isChannel: Bool { kind == "channel" }
        var isBot: Bool { avatar != nil && !isChannel }
        /// The Bot a 1:1 chat is with: its one other member is an agent with a face.
        var botId: String? {
            guard isChannel, group != true, let faces, faces.count == 1, faces[0].agent?.avatar != nil else { return nil }
            return faces[0].id
        }
        var isWaiting: Bool { waiting(at: .now) }
        /// As `AgentConversation.waiting(at:)`: a question snoozed until a time still to come waits on nobody.
        func waiting(at now: Date) -> Bool {
            (inputRequests ?? []).contains {
                (!["pending", "active"].contains(botOnboarding ?? "") || $0.category != "preference") && !($0.snoozedUntil.map { $0 > now } ?? false)
            }
        }
        var isUnread: Bool { (activitySeq ?? 0) > (readSeq ?? 0) }
        /// An end-to-end encrypted team's names are ciphertext here: the widget has no key.
        var name: String {
            let name = [title, firstMessage].compactMap { $0 }.first { !$0.isEmpty } ?? ""
            return name.contains("e2e1.") ? String(localized: "Bot") : name
        }
    }

    private struct Page: Decodable { let conversations: [Row] }

    /// `channels` are the viewer's chats, `bots` their Bots, `asking` the rows with an open question.
    static func bots(team: String, channels: [Row], bots: [Row], asking: [Row]) -> [BotWidgetSnapshot.Bot] {
        let chatted = Set(channels.compactMap(\.botId))
        let rows = (channels + bots.filter { $0.isBot && !chatted.contains($0.sessionId) })
            .sorted { ($0.lastActiveAt ?? .distantPast) > ($1.lastActiveAt ?? .distantPast) }
        return rows.compactMap { row in
            guard let bot = row.isBot ? row : bots.first(where: { $0.sessionId == row.botId }) else { return nil }
            let waiting = asking.contains { $0.isWaiting && ($0.sessionId == bot.sessionId || $0.parentSessionId == bot.sessionId) }
            let state: BotWidgetSnapshot.State = waiting ? .waiting : bot.activeRun != nil ? .running : row.isUnread ? .unread : .read
            return BotWidgetSnapshot.Bot(
                teamId: row.teamId ?? team, sessionId: row.sessionId, botId: bot.sessionId, name: bot.name,
                avatar: bot.avatar, avatarBackground: bot.avatarBackground, runtime: bot.agentRuntime,
                lastActiveAt: row.lastActiveAt ?? .distantPast,
                // An end-to-end encrypted team's words are ciphertext here: the widget has no key.
                lastMessage: row.lastMessage.flatMap { $0.text.contains("e2e1.") ? nil : BotWidgetSnapshot.post($0.text, mine: $0.mine) }, state: state)
        }
    }

    /// The server refused the list because this account does not share data.
    struct NotSharing: Error {}

    /// Nil when the list fails; throws `NotSharing` when the server refuses it.
    typealias Get = (URLRequest) async throws -> Data?

    private static func live(_ request: URLRequest) async throws -> Data? {
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode else { return nil }
        return try answer(data, status: status)
    }

    static func answer(_ data: Data, status: Int) throws -> Data? {
        if status == 403, data.range(of: Data(#""ai_consent_required""#.utf8)) != nil { throw NotSharing() }
        return status == 200 ? data : nil
    }

    /// The snapshot as the server has it now, else the one the app and pushes last wrote.
    /// The widget never writes it: the app's own rule stays the one that does. A refused list
    /// removes it, so the Bot picker, which reads the file, lists nothing either.
    /// The sign-in is read again once the lists are in: after a sign-out or an account switch
    /// they are another sign-in's Bots, and the file the app cleared or rewrote is what to show.
    static func snapshot(
        session: () -> SharedShareSession.Record? = { try? SharedShareSession.read() }, get: Get = live,
        file: () -> BotWidgetSnapshot? = { BotWidgetSnapshot.load() }, remove: () -> Void = BotWidgetSnapshot.remove
    ) async -> BotWidgetSnapshot? {
        guard let lease = session() else { return file() }
        do {
            let bots = try await fetch(session: lease, get: get)
            if let bots, SharedShareSession.matches(session(), lease: lease) { return BotWidgetSnapshot(bots: bots) }
        } catch {
            if SharedShareSession.matches(session(), lease: lease) {
                remove()
                return nil
            }
        }
        return file()
    }

    /// Lists the signed-in viewer's Bots the way the app does. Nil when a list fails.
    static func fetch(session: SharedShareSession.Record, get: Get = live) async throws -> [BotWidgetSnapshot.Bot]? {
        guard let team = session.context?.teamID else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let raw = try decoder.singleValueContainer().decode(String.self)
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            guard let date = fractional.date(from: raw) ?? ISO8601DateFormatter().date(from: raw) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: raw))
            }
            return date
        }
        func list(_ query: [String: String]) async throws -> [Row]? {
            var components = URLComponents(url: session.backend.appending(path: "agent/conversations"), resolvingAgainstBaseURL: false)
            components?.queryItems = (["teamId": team, "limit": "100", "scope": "mine", "sort": "activity", "archived": "exclude"]
                .merging(query) { $1 }).map { URLQueryItem(name: $0.key, value: $0.value) }
            guard let url = components?.url else { return nil }
            var request = URLRequest(url: url, timeoutInterval: 15)
            request.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
            // The server lists nothing for an account that does not share data, as for the app.
            request.setValue(SharedShareSession.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
            guard let data = try await get(request) else { return nil }
            return (try? decoder.decode(Page.self, from: data))?.conversations
        }
        guard let mine = try await list(["kind": "channel"]), let shared = try await list(["kind": "channel", "scope": "shared"]),
              let bots = try await list(["bots": "true"]), let asking = try await list(["pendingDecision": "true"]) else { return nil }
        let seen = Set(mine.map(\.sessionId))
        return Self.bots(team: team, channels: mine + shared.filter { !seen.contains($0.sessionId) }, bots: bots, asking: asking)
    }
}
