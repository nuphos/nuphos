import Foundation

/// Thin client for api.nuphos.ai, or the self-hosted backend chosen on the
/// sign-in screen (`NuphosAPIBase.swift`). Every call takes the bearer token;
/// the session owns it.
extension NuphosAPI {
    // MARK: - Endpoints

    /// `GET /auth/me` — the same call the landing page's `getCurrentUser` makes.
    static func currentUser(token: String) async throws -> NuphosUser {
        try await get("auth/me", token: token, timeout: 10)
    }

    /// `GET /teams`. The desktop allows a long timeout here.
    static func teams(token: String, timeout: TimeInterval = 60) async throws -> [Team] {
        struct Envelope: Decodable { let teams: [Team] }
        let envelope: Envelope = try await get("teams", token: token, timeout: timeout)
        return envelope.teams
    }

    /// `GET /invitations`: the invitations to this account's email that nobody has answered yet. One
    /// to a team that is gone comes back without it and can never be accepted, so it is left out.
    static func pendingInvitations(token: String, timeout: TimeInterval = 20) async throws -> [TeamInvitation] {
        struct Envelope: Decodable { let invitations: [TeamInvitation]? }
        let envelope: Envelope = try await get("invitations", token: token, timeout: timeout)
        return (envelope.invitations ?? []).filter { $0.isPending && $0.team != nil }
    }

    /// `POST /invitations/:id/accept` joins the team; `.../reject` declines. A 404 `invitation_not_found`
    /// means it was answered or withdrawn meanwhile.
    static func answerInvitation(token: String, id: String, accept: Bool) async throws {
        let _: JSONValue = try await WorkspaceAPI.request(
            "invitations/\(id)/\(accept ? "accept" : "reject")", token: token, method: "POST", body: .object([:])
        )
    }

    /// `GET /teams/:id/members?includeRemoved=true`. Removed members are
    /// included so a plan by a since-departed teammate still resolves to a
    /// name and avatar.
    static func teamMembers(token: String, teamId: String, includeRemoved: Bool = true) async throws -> [TeamMember] {
        struct Envelope: Decodable { let members: [TeamMember] }
        let envelope: Envelope = try await get(
            "teams/\(teamId)/members",
            query: includeRemoved ? [URLQueryItem(name: "includeRemoved", value: "true")] : [],
            token: token, timeout: 20
        )
        return envelope.members
    }

    /// `GET /agent/conversations`. `teamId` is mandatory; `cursor` is the
    /// `lastActiveAt` of the previous page's last row. Trigger runs are
    /// excluded (no `triggerId`), matching the desktop's "Chats" listing.
    static func conversations(
        token: String,
        teamId: String,
        cursor: String? = nil,
        limit: Int = 30,
        search: String? = nil,
        scope: String = "mine",
        channels: Bool = false,
        bots: Bool = false,
        pendingDecision: Bool = false,
        includeOnboarding: Bool = false,
        archived: Bool = false
    ) async throws -> AgentConversationsPage {
        var query = [
            URLQueryItem(name: "teamId", value: teamId),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "scope", value: scope),
        ]
        // `sort=archived` lists only archived conversations, newest archived first.
        query += archived ? [URLQueryItem(name: "sort", value: "archived")]
            : [URLQueryItem(name: "sort", value: "activity"), URLQueryItem(name: "archived", value: "exclude")]
        if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        if let search, !search.isEmpty { query.append(URLQueryItem(name: "search", value: search)) }
        // Chats are their own listing: the server never mixes them with agents.
        if channels { query.append(URLQueryItem(name: "kind", value: "channel")) }
        // Only Bots, wherever they fall in the history.
        if bots { query.append(URLQueryItem(name: "bots", value: "true")) }
        // Only conversations with an open question, each with every parent above it.
        if pendingDecision { query.append(URLQueryItem(name: "pendingDecision", value: "true")) }
        if includeOnboarding { query.append(URLQueryItem(name: "includeOnboarding", value: "true")) }
        let observedAt = ProcessInfo.processInfo.systemUptime
        let page: AgentConversationsPage = try await get("agent/conversations", query: query, token: token, timeout: 20)
        for row in page.rows {
            RuntimeObservations.forAccount(token).receive(row.runtimeState, team: row.teamId ?? teamId, session: row.sessionId, observedAt: observedAt)
            ConversationUnread.forAccount(token).receive(team: row.teamId ?? teamId, session: row.sessionId, activity: row.activitySeq, read: row.readSeq, displayed: false)
        }
        return page
    }

    /// `GET /agent/conversations/:sessionId?teamId=&tail=` — the last `tail`
    /// messages of a conversation.
    static func conversationDetail(
        token: String, teamId: String, sessionId: String, tail: Int = 100, displayed: Bool = true
    ) async throws -> AgentConversationDetail {
        let data = try await getData(
            "agent/conversations/\(sessionId)",
            // `runtimeState=omit`: the server still probes the runtime when a run is
            // live, and otherwise answers with the state it last recorded, like the
            // list. Probing on every read made a slow computer hold each one for 3 s.
            query: [URLQueryItem(name: "teamId", value: teamId), URLQueryItem(name: "tail", value: String(tail)),
                    URLQueryItem(name: "runtimeState", value: "omit")],
            token: token,
            timeout: 20
        )
        guard let detail = try? await decode(AgentConversationDetail.self, from: data) else { throw Failure.invalidResponse }
        // A probe reads one message: only a full read is worth opening the chat on.
        if tail > 1 { LaunchCache.storeChat(data, as: sessionId, team: teamId, token: token) }
        ConversationUnread.forAccount(token).receive(team: teamId, session: sessionId, activity: detail.activitySeq, read: detail.readSeq, displayed: displayed)
        return detail
    }

    /// `GET /agent/conversations/:sessionId/messages`: up to 1,000 messages before the index `before`.
    /// Kept nowhere: an encrypted chat's words stay in memory.
    static func messagesBefore(_ before: Int, token: String, teamId: String, sessionId: String) async throws -> EarlierMessages {
        try await get(
            "agent/conversations/\(sessionId)/messages",
            query: [URLQueryItem(name: "teamId", value: teamId), URLQueryItem(name: "before", value: String(before)),
                    URLQueryItem(name: "limit", value: "1000")],
            token: token, timeout: 20
        )
    }

    /// The last full read of a conversation on this device, to show while it is read again.
    static func cachedConversationDetail(token: String, sessionId: String) -> AgentConversationDetail? {
        LaunchCache.chat(sessionId, token: token).flatMap { try? decoder.decode(AgentConversationDetail.self, from: $0) }
    }

    /// `GET /agent/credential-options?teamId=` — the IAM the agent may use.
    static func credentialOptions(token: String, teamId: String) async throws -> CredentialCatalog {
        let json: JSONValue = try await get("agent/credential-options", query: [URLQueryItem(name: "teamId", value: teamId)], token: token, timeout: 20)
        return CredentialCatalog(json: json["options"] ?? json)
    }

    /// `GET /teams/:id/agent-runtimes` — the runtimes a new chat can start on.
    static func runtimeInstances(token: String, teamId: String) async throws -> [RuntimeInstance] {
        /// A runtime this build can't decode (e.g. a newer provider) is skipped, not fatal to the list.
        struct Entry: Decodable {
            let runtime: RuntimeInstance?
            init(from decoder: Decoder) throws { runtime = try? RuntimeInstance(from: decoder) }
        }
        struct Envelope: Decodable { let runtimes: [Entry] }
        let envelope: Envelope = try await get("teams/\(teamId)/agent-runtimes", token: token, timeout: 20)
        return envelope.runtimes.compactMap(\.runtime)
    }

    static func runtimeQuotas(token: String, teamId: String) async throws -> [RuntimeQuota] {
        struct Entry: Decodable {
            let quota: RuntimeQuota?
            init(from decoder: Decoder) throws { quota = try? RuntimeQuota(from: decoder) }
        }
        struct Envelope: Decodable { let quotas: [Entry] }
        let envelope: Envelope = try await get("teams/\(teamId)/agent-runtimes/quota", token: token, timeout: 30)
        return envelope.quotas.compactMap(\.quota)
    }

    /// `GET /teams/:id/favorites` — pinned chats live here.
    static func sidebarFavorites(token: String, teamId: String) async throws -> SidebarFavorites {
        try await get("teams/\(teamId)/favorites", token: token, timeout: 20)
    }

    /// `PUT /teams/:id/favorites` — replaces the whole list. A 409 means it changed
    /// since `revision` was read.
    static func saveSidebarFavorites(token: String, teamId: String, entries: [SidebarFavorites.Entry], revision: Int) async throws {
        struct Body: Encodable { let expectedRevision: Int; let entries: [SidebarFavorites.Entry] }
        try await AgentChatAPI.send("PUT", "teams/\(teamId)/favorites", token: token, body: Body(expectedRevision: revision, entries: entries), timeout: 20)
    }

    // MARK: - Transport

    private struct ErrorEnvelope: Decodable {
        struct Inner: Decodable { let message: String? }
        let error: Inner?
    }

    /// Read off the main actor (`decode`), so it and its date styles are `nonisolated`.
    private nonisolated static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let raw = try decoder.singleValueContainer().decode(String.self)
            if let date = parseDate(raw) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Bad date: \(raw)"))
        }
        return d
    }()

    /// An ISO 8601 date with or without fractional seconds, `Z` or an offset like `+09:00`.
    nonisolated static func parseDate(_ raw: String) -> Date? {
        let styles: [Date.ISO8601FormatStyle] = [
            .init(includingFractionalSeconds: true), .init(),
            .init(timeZoneSeparator: .colon, includingFractionalSeconds: true), .init(timeZoneSeparator: .colon),
        ]
        for style in styles { if let date = try? Date(raw, strategy: style) { return date } }
        return nil
    }

    /// Decoding a page of conversations is the longest thing a poll does: off the main actor,
    /// so scrolling does not wait for it (#6513).
    @concurrent private static func decode<T: Decodable>(_ type: T.Type, from data: Data) async throws -> sending T {
        try decoder.decode(type, from: data)
    }


    private static func get<T: Decodable>(
        _ path: String, query: [URLQueryItem] = [], token: String, timeout: TimeInterval
    ) async throws -> T {
        let data = try await getData(path, query: query, token: token, timeout: timeout)
        do { return try await decode(T.self, from: data) } catch { throw Failure.invalidResponse }
    }

    private static func getData(
        _ path: String, query: [URLQueryItem] = [], token: String, timeout: TimeInterval
    ) async throws -> Data {
        var components = URLComponents(url: NuphosAPI.baseURL(for: token).appending(path: path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query }

        var request = URLRequest(url: components.url!)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(AgentChatAPI.appLanguage, forHTTPHeaderField: "Accept-Language")
        request.setValue("nuphos-ios/\(appVersion)", forHTTPHeaderField: "x-atlas-client")
        request.setValue(AccountAPI.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        request.timeoutInterval = timeout

        let (data, response) = try await TeamTextTransport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.invalidResponse }

        switch http.statusCode {
        case 200..<300:
            return data
        case 401, 403:
            throw reauthFailure(data) ?? .unauthorized
        default:
            let message = (try? decoder.decode(ErrorEnvelope.self, from: data))?.error?.message
            throw Failure.http(http.statusCode, message: message)
        }
    }

    private static var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    }
}
