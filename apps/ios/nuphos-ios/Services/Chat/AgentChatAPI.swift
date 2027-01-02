import Foundation

/// The chat-side endpoints of api.nuphos.ai — request builders and small
/// JSON calls. Streaming itself lives in `ChatSession` on top of `SSEClient`.
enum AgentChatAPI {
    static var baseURL: URL { NuphosAPI.baseURL }

    struct ChatRequest: Encodable {
        var id: String
        var teamId: String
        var messages: [ChatMessage]
        var baseIndex: Int?
        var streamId: String
        var resume: Bool?
        var resumeFrom: Int?
        var continueAfterInterruption: Bool?
        var resumeReason: String?
        var permissionMode: String?
        var credentialAccess: JSONValue?
        var agentRuntime: String?
        var runtimeId: String?
        var initialSessionConfig: [String: String]?
        var clientCapabilities: [String: Bool]?
    }

    /// The `POST /agent/chat` request. `accept-encoding: identity` is
    /// load-bearing: a compressed SSE body gets buffered.
    static func chatRequest(token: String, body: ChatRequest) throws -> URLRequest {
        var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "agent/chat"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        request.setValue("text/event-stream", forHTTPHeaderField: "accept")
        request.setValue("identity", forHTTPHeaderField: "accept-encoding")
        request.setValue(clientVersion, forHTTPHeaderField: "x-atlas-client")
        request.setValue(AccountAPI.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        request.setValue(Locale.current.identifier.replacingOccurrences(of: "_", with: "-"), forHTTPHeaderField: "x-atlas-locale")
        request.setValue("/teams/\(body.teamId)/agent/\(body.id)", forHTTPHeaderField: "x-atlas-url")
        // URLSession's idle timeout between packets, not a deadline for the
        // turn: it covers a stalled upload, and heartbeats keep a live stream
        // well inside it.
        request.timeoutInterval = 60
        let data = try encoder.encode(body)
        try ChatPayload.check(data)
        request.httpBody = data
        return request
    }

    /// Sends one message from outside the chat screen: a notification reply.
    /// The server reads the history itself, queues behind a running turn, and
    /// keeps the turn going after this returns, so only the headers are awaited.
    /// iOS ends the app 30 seconds after a notification action, so every step
    /// together gets less: the caller still has time to say the reply was not sent.
    static func reply(
        token: String, teamId: String, sessionId: String, text: String, within limit: Duration = .seconds(25)
    ) async throws {
        let message = ChatMessage(role: .user, parts: [.text(.init(text: text, state: .done))])
        let request = try chatRequest(token: token, body: .init(
            id: sessionId, teamId: teamId, messages: [message], streamId: UUID().uuidString.lowercased()))
        let (answers, answer) = AsyncThrowingStream.makeStream(of: URLResponse.self)
        let sending = Task {
            do {
                let sealed = try await TeamTextTransport.sealed(request)
                // Opening the team key goes on past the limit; the reply must not go out after it.
                try Task.checkCancellation()
                let (bytes, response) = try await URLSession.shared.bytes(for: sealed)
                bytes.task.cancel()
                answer.yield(response)
            } catch { answer.finish(throwing: error) }
        }
        let deadline = Task {
            try await Task.sleep(for: limit)
            sending.cancel()
            answer.finish(throwing: URLError(.timedOut))
        }
        defer { deadline.cancel() }
        let response = try await answers.first { _ in true }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        await TeamTextTransport.checkNotice(status)
        guard (200..<300).contains(status) else {
            throw NuphosAPI.Failure.invalidResponse
        }
    }

    /// `POST /agent/chat/:streamId/abort`. `local` only means the runtime
    /// was told to stop; the turn ends when its terminal frames arrive.
    enum AbortStatus: String { case local, forwarded, notFound = "not_found", failed }

    static func abort(token: String, streamId: String) async -> AbortStatus {
        var request = URLRequest(url: NuphosAPI.baseURL(for: token).appending(path: "agent/chat/\(streamId)/abort"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        request.timeoutInterval = 10
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse else { return .failed }
        if http.statusCode == 404 { return .notFound }
        guard (200..<300).contains(http.statusCode),
              let json = try? JSONDecoder().decode(JSONValue.self, from: data) else { return .failed }
        return AbortStatus(rawValue: json["status"]?.stringValue ?? "") ?? .local
    }

    /// `PUT /agent/conversations/:id/transcript` — delete-absent sync.
    /// Throws `Conflict.transcriptOutOfSync(storedMessageCount:)` on 409.
    /// Returns whether it was stored: the server can accept a transcript and skip it.
    @discardableResult
    static func putTranscript(
        token: String, teamId: String, sessionId: String,
        title: String, messages: [ChatMessage], baseIndex: Int?,
        agentRuntime: String? = nil, runtimeId: String? = nil
    ) async throws -> Bool {
        struct Body: Encodable {
            var title: String
            var messages: [ChatMessage]
            var baseIndex: Int?
            var teamId: String
            var agentRuntime: String?
            var runtimeId: String?
        }
        let body = Body(
            title: title, messages: messages, baseIndex: (baseIndex ?? 0) > 0 ? baseIndex : nil, teamId: teamId,
            agentRuntime: agentRuntime, runtimeId: runtimeId
        )
        let data = try await send(
            "PUT", "agent/conversations/\(sessionId)/transcript",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: body
        )
        let json = try? JSONDecoder().decode(JSONValue.self, from: data)
        return json?["skipped"] == nil
    }

    struct PushDevice: Encodable {
        var token: String
        var deviceId: String
        var environment: String
        var bundleId: String
        var liveActivityStartToken: String?
        var computerAlerts: Bool
        /// The picked app icon, which the Live Activity shows.
        var appIcon: String
        var platform = "ios"
    }

    /// `PUT /push/devices` — idempotent per (user, device).
    static func registerPushDevice(token: String, device: PushDevice) async throws {
        try await send("PUT", "push/devices", token: token, body: device, timeout: 15)
    }

    struct LiveActivityToken: Encodable {
        let token: String
        let teamId: String
        let sessionId: String
        let environment: String
        let deviceId: String
    }

    /// `PUT /push/live-activities` — puts the conversation on the phone's card.
    static func registerLiveActivity(token: String, activity: LiveActivityToken) async throws {
        try await send("PUT", "push/live-activities", token: token, body: activity, timeout: 15)
    }

    /// `DELETE /push/live-activities/:token`: the card was dismissed or ended.
    static func unregisterLiveActivity(token: String, liveActivityToken: String) async throws {
        try await send("DELETE", "push/live-activities/\(liveActivityToken)", token: token, body: Optional<Int>.none, timeout: 10)
    }

    /// `DELETE /push/devices/:token`.
    static func unregisterPushDevice(token: String, deviceToken: String) async throws {
        try await send("DELETE", "push/devices/\(deviceToken)", token: token, body: Optional<Int>.none, timeout: 10)
    }

    /// `PATCH /agent/conversations/:id/archive`.
    static func setArchived(token: String, teamId: String, sessionId: String, archived: Bool) async throws {
        struct Body: Encodable { var archived: Bool; var teamId: String }
        _ = try await send(
            "PATCH", "agent/conversations/\(sessionId)/archive",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(archived: archived, teamId: teamId)
        )
    }

    static func rename(token: String, teamId: String, sessionId: String, title: String) async throws {
        struct Body: Encodable { let title: String }
        _ = try await send(
            "PATCH", "agent/conversations/\(sessionId)/title",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(title: title)
        )
    }

    /// `PATCH …/avatar` — a Bot's face and the tint it sits on; `none` clears the tint.
    static func setAvatar(token: String, teamId: String, sessionId: String, avatar: String, background: String) async throws {
        struct Body: Encodable { let avatar: String; let background: String }
        _ = try await send(
            "PATCH", "agent/conversations/\(sessionId)/avatar",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(avatar: avatar, background: background)
        )
    }

    /// `PUT …/avatar/image` — a photo for a Bot's face, as Desktop uploads it. The backend re-encodes
    /// it to a 256px WebP and answers with the URL it now serves it from.
    static func uploadAvatar(token: String, teamId: String, sessionId: String, image: Data) async throws -> String {
        struct Uploaded: Decodable { let avatar: String }
        let data = try await send(
            "PUT", "agent/conversations/\(sessionId)/avatar/image",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: nil as String?, timeout: 60, imageBody: image
        )
        return try JSONDecoder().decode(Uploaded.self, from: data).avatar
    }

    /// `GET /agent/bot-faces` — the faces this team can pick, by name without `.svg`.
    static func botFaces(token: String, teamId: String) async throws -> Set<String> {
        struct Faces: Decodable { let faces: [String] }
        let data = try await send("GET", "agent/bot-faces", query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: nil as String?)
        return Set(try JSONDecoder().decode(Faces.self, from: data).faces)
    }

    /// `GET /agent/team-directory` — the team's people, each with their Bots, public or not.
    static func teamDirectory(token: String, teamId: String) async throws -> [TeamDirectoryMember] {
        struct Directory: Decodable { let members: [TeamDirectoryMember] }
        let data = try await send("GET", "agent/team-directory", query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: nil as String?)
        let members = try JSONDecoder().decode(Directory.self, from: data).members
        await BotFaces.shared.learn(members)
        return members
    }

    /// `PATCH …/instructions` — the owner rewrites a Bot's standing instructions; returns them as saved.
    static func setBotInstructions(token: String, teamId: String, sessionId: String, instructions: String) async throws -> String {
        struct Body: Codable { let instructions: String }
        let data = try await send(
            "PATCH", "agent/conversations/\(sessionId)/instructions",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(instructions: instructions)
        )
        return try JSONDecoder().decode(Body.self, from: data).instructions
    }

    /// `POST /agent/bots` — a Bot with the picked name and face, on the
    /// runtime a new chat would use (#1691).
    static func createBot(token: String, teamId: String, title: String, avatar: String, runtime: RuntimeInstance?) async throws -> String {
        struct Body: Encodable { let title: String; let avatar: String; let runtimeId: String?; let agentRuntime: String?; let runtimeLabel: String? }
        let data = try await send(
            "POST", "agent/bots", query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
            body: Body(title: title, avatar: avatar, runtimeId: runtime?.id, agentRuntime: runtime?.provider.rawValue, runtimeLabel: runtime?.label)
        )
        return try JSONDecoder().decode(Created.self, from: data).sessionId
    }

    /// A chat: `POST /agent/channels`. Unnamed, it is called by who is in it.
    static func createChannel(token: String, teamId: String, group: Bool = false, title: String = "") async throws -> String {
        var body: [String: JSONValue] = [:]
        if group { body["group"] = .bool(true) }
        if !title.isEmpty { body["title"] = .string(title) }
        let data = try await send("POST", "agent/channels", query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: body)
        return try JSONDecoder().decode(Created.self, from: data).sessionId
    }

    /// A Bot's 1:1 chat: an unnamed chat, so it is called by the Bot, then
    /// `POST …/agents` to bring the Bot in.
    static func createBotChannel(token: String, teamId: String, botId: String) async throws -> String {
        let channelId = try await createChannel(token: token, teamId: teamId)
        _ = try await send("POST", "agent/conversations/\(channelId)/agents",
                           query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: ["sessionId": botId])
        return channelId
    }

    /// `agent/conversations/:id/participants` and `…/access`, a Task's or a chat's:
    /// every call answers with the whole access state.
    static func access<B: Encodable>(
        _ method: String, _ path: String, body: B?, token: String, teamId: String, sessionId: String
    ) async throws -> SessionAccess {
        let data = try await send(
            method, "agent/conversations/\(sessionId)/\(path)",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: body, timeout: 12
        )
        return try JSONDecoder().decode(SessionAccess.self, from: data)
    }

    private struct Created: Decodable { let sessionId: String }

    /// `POST /agent/conversations/:id/bot` makes a Task a Bot and asks it to
    /// name itself; `PATCH …/avatar` with null turns a Bot back into a Task.
    static func setBot(_ bot: Bool, token: String, teamId: String, sessionId: String) async throws {
        struct NoFace: Encodable { let avatar: String? = nil }
        let query = [URLQueryItem(name: "teamId", value: teamId)]
        if bot {
            _ = try await send("POST", "agent/conversations/\(sessionId)/bot", query: query, token: token, body: [String: String]())
        } else {
            _ = try await send(
                "PATCH", "agent/conversations/\(sessionId)/avatar", query: query, token: token, body: NoFace(), encodeNulls: true
            )
        }
    }

    /// `PUT` / `DELETE /agent/conversations/:id/watch` — whether this user gets
    /// the chat's push notifications. Unwatching also unwatches its threads.
    static func setWatching(token: String, teamId: String, sessionId: String, watching: Bool) async throws {
        _ = try await send(
            watching ? "PUT" : "DELETE", "agent/conversations/\(sessionId)/watch",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none
        )
    }

    /// `DELETE /agent/conversations/:id/parent` — stops nesting a thread under its opener.
    static func unlinkParent(token: String, teamId: String, sessionId: String) async throws {
        _ = try await send(
            "DELETE", "agent/conversations/\(sessionId)/parent",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none
        )
    }

    /// `POST /agent/conversations/:id/read` — the server keeps the larger marker.
    static func markRead(token: String, teamId: String, sessionId: String, seq: Int) async throws -> ConversationUnread.Marker {
        struct Body: Encodable { var seq: Int }
        struct State: Decodable { let activitySeq: Int; let readSeq: Int }
        let data = try await send("POST", "agent/conversations/\(sessionId)/read",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(seq: seq))
        let state = try JSONDecoder().decode(State.self, from: data)
        return ConversationUnread.Marker(activity: state.activitySeq, read: state.readSeq)
    }

    /// `POST /teams/:id/agent-runtimes/:runtimeId/sign-in-requests` — asks whoever can
    /// sign this conversation's agent in, through their Inbox and a push. Answers with
    /// whom it asked.
    static func runtimeSignInAsk(token: String, teamId: String, runtimeId: String, sessionId: String) async throws -> String {
        struct Body: Encodable { var sessionId: String }
        struct Asked: Decodable { let askedName: String }
        let data = try await send("POST", "teams/\(teamId)/agent-runtimes/\(runtimeId)/sign-in-requests",
            token: token, body: Body(sessionId: sessionId))
        return try JSONDecoder().decode(Asked.self, from: data).askedName
    }

    /// `POST /agent/conversations/:id/secrets` — the secure input card: the
    /// value goes to a file on the agent's runtime, and only its path comes back.
    static func saveSecret(token: String, teamId: String, sessionId: String, name: String, value: String) async throws -> String {
        struct Body: Encodable { var name: String; var value: String }
        struct Saved: Decodable { let path: String }
        let data = try await send("POST", "agent/conversations/\(sessionId)/secrets",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(name: name, value: value))
        return try JSONDecoder().decode(Saved.self, from: data).path
    }

        /// `PATCH /agent/conversations/:id/credentials` — the conversation's whole credential
    /// selection, as its owner sets it. The server answers an open integration question
    /// the selection now covers, and tells the agent.
    static func updateCredentials(token: String, teamId: String, sessionId: String, selection: CredentialSelection) async throws {
        _ = try await send("PATCH", "agent/conversations/\(sessionId)/credentials",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
            body: JSONValue.object(["teamId": .string(teamId), "credentialAccess": selection.json]))
    }

    /// `POST /agent/conversations/:id/decisions/:requestId/resolve` — marks a question answered,
    /// or `dismissed`: closed unanswered, and the agent that asked is told, with `reason` if given.
    static func resolveDecision(
        token: String, teamId: String, sessionId: String, requestId: String, resolution: String = "answered",
        reason: String? = nil
    ) async throws {
        struct Body: Encodable { var resolution: String; var reason: String? }
        _ = try await send("POST", "agent/conversations/\(sessionId)/decisions/\(requestId)/resolve",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(resolution: resolution, reason: reason))
    }

    /// `POST /agent/conversations/:id/decisions/:requestId/snooze` — its owner sets an open question
    /// aside until `until`, at most 30 days ahead, or brings it back with nil. The agent is not told.
    static func snoozeDecision(token: String, teamId: String, sessionId: String, requestId: String, until: Date?) async throws {
        let at = until.map { JSONValue.string(ISO8601DateFormatter().string(from: $0)) } ?? .null
        _ = try await send("POST", "agent/conversations/\(sessionId)/decisions/\(requestId)/snooze",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: JSONValue.object(["until": at]))
    }

    /// `POST /agent/conversations/:id/steer` — hands a message to the turn
    /// already running, without opening a second stream.
    /// `queuedId` names one of the sender's messages waiting in the session
    /// queue: the server takes it off the queue as it steers it.
    static func steer(token: String, teamId: String, sessionId: String, text: String, queuedId: String? = nil) async throws -> String {
        struct Body: Encodable { var text: String; var queuedId: String? }
        struct Receipt: Decodable { let messageId: String }
        let data = try await send("POST", "agent/conversations/\(sessionId)/steer",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(text: text, queuedId: queuedId))
        return try JSONDecoder().decode(Receipt.self, from: data).messageId
    }

    /// One message waiting in the session queue, in the order it runs.
    struct QueuedMessage: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let mine: Bool
        let text: String
    }

    /// The agent's usage limit holding the queue: the server retries it once
    /// usage resets, at `until` when the reset is known (#4573).
    struct QueueHold: Equatable, Sendable {
        let until: Date?

        /// The queued strip's status line while the hold lasts, as on Desktop.
        func notice(now: Date = .now) -> String {
            if let time = RuntimeQuota.resetsDuration(until, now: now) {
                return String(localized: "Out of usage. These run when usage resets in \(time).")
            }
            return String(localized: "Out of usage. These run when usage resets.")
        }
    }

    /// The session queue: its waiting messages, and the usage hold on them if any.
    struct Queue: Equatable, Sendable {
        let messages: [QueuedMessage]
        let held: QueueHold?
    }

    /// `GET /agent/conversations/:id/queue`: everyone's waiting messages.
    static func queue(token: String, teamId: String, sessionId: String) async throws -> Queue {
        let data = try await send("GET", "agent/conversations/\(sessionId)/queue",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none)
        return try decodeQueue(data)
    }

    /// Only a usage hold counts: any other reason the server may add later
    /// leaves the strip as it is, and an unreadable reset reads as unknown.
    static func decodeQueue(_ data: Data) throws -> Queue {
        struct Wire: Decodable {
            struct Held: Decodable { let reason: String?; let until: String? }
            let messages: [QueuedMessage]
            let held: Held?
        }
        let wire = try JSONDecoder().decode(Wire.self, from: data)
        let held = wire.held.flatMap { held in
            held.reason == "usage_limit" ? QueueHold(until: held.until.flatMap(instant)) : nil
        }
        return Queue(messages: wire.messages, held: held)
    }

    private static func instant(_ raw: String) -> Date? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return iso.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }

    /// `DELETE /agent/conversations/:id/queue/:messageId` takes one of the
    /// sender's waiting messages back; 404 once its turn started.
    static func unqueue(token: String, teamId: String, sessionId: String, messageId: String) async throws {
        _ = try await send("DELETE", "agent/conversations/\(sessionId)/queue/\(messageId)",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none)
    }

    /// The server's word on the Stop: "runtime_unreachable" when the runtime
    /// never heard it and the turn was stopped on the server instead.
    static func cancelRuntime(token: String, teamId: String, sessionId: String) async throws -> String? {
        struct Stop: Decodable { let status: String? }
        let data = try await send("POST", "agent/conversations/\(sessionId)/cancel-runtime",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none)
        return (try? JSONDecoder().decode(Stop.self, from: data))?.status
    }

    struct RuntimeMove: Decodable { let runtimeId: String; let runtimeLabel: String; let agentRuntime: String }

    /// `POST /agent/conversations/:id/runtime` — moves the conversation to
    /// another agent. Only its history moves; older backends require `mode`.
    static func moveRuntime(token: String, teamId: String, sessionId: String, runtimeId: String) async throws -> RuntimeMove {
        struct Body: Encodable { var runtimeId: String; var mode: String }
        let data = try await send(
            "POST", "agent/conversations/\(sessionId)/runtime",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
            body: Body(runtimeId: runtimeId, mode: "history"), timeout: 120
        )
        return try JSONDecoder().decode(RuntimeMove.self, from: data)
    }

    /// `GET /agent/conversations/:id/resources`.
    static func sessionResources(token: String, teamId: String, sessionId: String) async throws -> [SessionResource] {
        struct List: Decodable { let resources: [SessionResource] }
        let data = try await send(
            "GET", "agent/conversations/\(sessionId)/resources",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none, timeout: 12
        )
        return try JSONDecoder().decode(List.self, from: data).resources
    }

    /// `GET /agent/conversations/:id/model-config`.
    static func sessionConfig(token: String, teamId: String, sessionId: String) async throws -> SessionConfigState {
        let data = try await send(
            "GET", "agent/conversations/\(sessionId)/model-config",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none, timeout: 20
        )
        return try JSONDecoder().decode(SessionConfigState.self, from: data)
    }

    /// `PATCH /agent/conversations/:id/model-config` — 409 `runtime_busy`
    /// while a reply runs.
    static func setSessionConfig(token: String, teamId: String, sessionId: String, configId: String, value: String) async throws -> SessionConfigState {
        struct Body: Encodable { var configId: String; var value: String }
        let data = try await send(
            "PATCH", "agent/conversations/\(sessionId)/model-config",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Body(configId: configId, value: value), timeout: 20
        )
        return try JSONDecoder().decode(SessionConfigState.self, from: data)
    }

    /// `POST …/messages/:id/feedback`.
    static func feedback(token: String, teamId: String, sessionId: String, messageId: String, rating: String?, comment: String? = nil) async throws {
        struct Body: Encodable { var rating: String?; var comment: String?; var teamId: String }
        _ = try await send(
            "POST", "agent/conversations/\(sessionId)/messages/\(messageId)/feedback",
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token,
            body: Body(rating: rating, comment: comment, teamId: teamId), encodeNulls: true
        )
    }

    /// `PUT` (add) or `DELETE` (take back) `…/messages/:id/reactions/:emoji`:
    /// the viewer's own reaction. `appending(path:)` percent-encodes the emoji.
    static func react(token: String, teamId: String, sessionId: String, messageId: String, emoji: String, add: Bool) async throws {
        _ = try await send(
            add ? "PUT" : "DELETE", reactionPath(sessionId: sessionId, messageId: messageId, emoji: emoji),
            query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none
        )
    }

    static func reactionPath(sessionId: String, messageId: String, emoji: String) -> String {
        "agent/conversations/\(sessionId)/messages/\(messageId)/reactions/\(emoji)"
    }

    // MARK: Auto Mode

    /// `GET /agent/auto-mode/bypass?sessionId=` → whether this conversation
    /// runs every command without asking.
    static func bypass(token: String, sessionId: String) async throws -> Bool {
        let data = try await send("GET", "agent/auto-mode/bypass", query: [URLQueryItem(name: "sessionId", value: sessionId)], token: token, body: Optional<Int>.none)
        let json = try JSONDecoder().decode(JSONValue.self, from: data)
        return json["bypass"]?.boolValue ?? false
    }

    /// `PUT /agent/auto-mode/bypass` — the only way to change the mode after
    /// the first message.
    static func setBypass(token: String, sessionId: String, bypass: Bool) async throws {
        struct Body: Encodable { var sessionId: String; var bypass: Bool }
        _ = try await send("PUT", "agent/auto-mode/bypass", token: token, body: Body(sessionId: sessionId, bypass: bypass))
    }

    // MARK: Plans

    static func plan(token: String, teamId: String, planId: String) async throws -> Plan {
        let data = try await send("GET", "agent/plans/\(planId)", query: [URLQueryItem(name: "teamId", value: teamId)], token: token, body: Optional<Int>.none)
        return try decodePlan(data)
    }

    static func updatePlan(token: String, teamId: String, planId: String, status: String) async throws -> Plan {
        struct Body: Encodable { var status: String; var teamId: String }
        let data = try await send(
            "PATCH", "agent/plans/\(planId)", query: [URLQueryItem(name: "teamId", value: teamId)],
            token: token, body: Body(status: status, teamId: teamId)
        )
        return try decodePlan(data)
    }

    private static func decodePlan(_ data: Data) throws -> Plan {
        let json = try JSONDecoder().decode(JSONValue.self, from: data)
        // Either the plan itself or `{ plan: … }`.
        let node = json["plan"] ?? json
        guard let plan = Plan(json: node) else { throw NuphosAPI.Failure.invalidResponse }
        return plan
    }

    // MARK: Transport

    enum Conflict: LocalizedError {
        case transcriptOutOfSync(storedMessageCount: Int?)
        case streamNotResumable
        case streamConflict
        case conversationBusy
        case runtimeNotReady
        case runtimeLoginRequired
        case runtimeDisabled
        case runtimeNotFound
        case runtimeOffline
        case runtimeUnavailable(String)
        case runtimeBusy
        case conversationNotRunning
        case conversationInUseByTeammate
        case other(code: String?, message: String, status: Int)

        var errorDescription: String? {
            switch self {
            case .transcriptOutOfSync: String(localized: "The task changed elsewhere; resyncing.")
            case .streamNotResumable: String(localized: "The previous reply can no longer be resumed.")
            case .streamConflict: String(localized: "That stream belongs to another task.")
            case .conversationBusy: String(localized: "This chat is busy with another reply.")
            case .runtimeNotReady: String(localized: "The runtime is not ready for a new message yet. Try again in a moment.")
            case .runtimeLoginRequired: String(localized: "This runtime is signed out. Sign it in from the Runtimes page, or switch to another runtime.")
            case .runtimeDisabled: String(localized: "This task's runtime is disabled. Switch to another runtime to continue.")
            case .runtimeNotFound: String(localized: "This runtime is no longer available in this team. Switch to another runtime to continue.")
            case .runtimeOffline: String(localized: "The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.")
            case .runtimeUnavailable(let message): message
            case .runtimeBusy: String(localized: "Wait for the current reply to finish before changing model settings.")
            case .conversationNotRunning: String(localized: "This task is no longer running.")
            case .conversationInUseByTeammate: String(localized: "A teammate is using this task right now. Try again after their turn finishes.")
            case .other(_, let message, _): message
            }
        }
    }

    /// The errors another runtime gets past: the conversation shows Switch runtime beside them.
    static let switchRuntimeErrors: Set<String> = Set(
        [Conflict.runtimeLoginRequired, .runtimeDisabled, .runtimeNotFound, .runtimeOffline].compactMap(\.errorDescription)
    )

    /// Parses an Atlas error body into a typed conflict.
    static func conflict(status: Int, body: String?) -> Conflict {
        if status == 413 { return .other(code: "payload_too_large", message: ChatPayload.tooLargeMessage, status: status) }
        var code: String?
        var message = body ?? String(localized: "Nuphos returned status \(status).")
        var stored: Int?
        if let body, let data = body.data(using: .utf8),
           let json = try? JSONDecoder().decode(JSONValue.self, from: data) {
            let error = json["error"] ?? json
            code = error["code"]?.stringValue
            message = error["message"]?.stringValue ?? message
            stored = error["details"]?["storedMessageCount"]?.numberValue.map(Int.init)
        }
        switch code {
        case "transcript_out_of_sync": return .transcriptOutOfSync(storedMessageCount: stored)
        case "stream_not_resumable": return .streamNotResumable
        case "stream_conflict": return .streamConflict
        case "conversation_busy": return .conversationBusy
        case "runtime_not_accepting_message": return .runtimeNotReady
        case "runtime_login_required": return .runtimeLoginRequired
        case "runtime_disabled": return .runtimeDisabled
        case "runtime_not_found": return .runtimeNotFound
        case "runtime_offline": return .runtimeOffline
        case "runtime_unavailable": return .runtimeUnavailable(message)
        case "runtime_busy": return .runtimeBusy
        case "conversation_not_running": return .conversationNotRunning
        case "conversation_in_use_by_teammate": return .conversationInUseByTeammate
        default: return .other(code: code, message: message, status: status)
        }
    }

    static let encoder = ChatMessage.wireEncoder

    /// The language the app shows, which the backend writes an offline Bot's sentence in (#7214).
    nonisolated static var appLanguage: String { Bundle.main.preferredLocalizations.first ?? "en" }

    static var clientVersion: String {
        "nuphos-ios/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")"
    }

    @discardableResult
    static func send<B: Encodable>(
        _ method: String, _ path: String, query: [URLQueryItem] = [], token: String, body: B?, encodeNulls: Bool = false,
        timeout: TimeInterval = 30, zipBody: Data? = nil, imageBody: Data? = nil
    ) async throws -> Data {
        try await StepUp.signingInAgain(token: token) { token in
            try await StepUp.retrying(token: token) {
                try await sendOnce(method, path, query: query, token: token, body: body, timeout: timeout, zipBody: zipBody, imageBody: imageBody)
            }
        }
    }

    /// Path segments that would not stay under their route
    /// (`..`, an encoded slash or dot, a backslash, `?`, `#`) are refused before sending.
    static func isSafeRequestPath(_ path: String) -> Bool {
        path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { segment in
            let lower = segment.lowercased()
            return lower != "." && lower != ".." && !lower.contains("%2e") && !lower.contains("%2f") && !lower.contains("%5c")
                && !segment.contains { "\\?#".contains($0) }
        }
    }

    private static func sendOnce<B: Encodable>(
        _ method: String, _ path: String, query: [URLQueryItem], token: String, body: B?, timeout: TimeInterval, zipBody: Data?, imageBody: Data?
    ) async throws -> Data {
        guard isSafeRequestPath(path) else { throw URLError(.badURL) }
        var components = URLComponents(url: NuphosAPI.baseURL(for: token).appending(path: path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        request.setValue("application/json", forHTTPHeaderField: "accept")
        request.setValue(appLanguage, forHTTPHeaderField: "accept-language")
        request.setValue(clientVersion, forHTTPHeaderField: "x-atlas-client")
        request.setValue(AccountAPI.aiConsentVersion, forHTTPHeaderField: "x-nuphos-ai-consent-version")
        request.timeoutInterval = timeout
        if let zipBody {
            request.setValue("application/zip", forHTTPHeaderField: "content-type")
            request.httpBody = zipBody
        } else if let imageBody {
            request.setValue("application/octet-stream", forHTTPHeaderField: "content-type")
            request.httpBody = imageBody
        } else if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            let data = try encoder.encode(body)
            if path.hasSuffix("/transcript") { try ChatPayload.check(data) }
            request.httpBody = data
        }
        let (data, response) = try await TeamTextTransport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw NuphosAPI.Failure.invalidResponse }
        if http.statusCode == 403, let failure = NuphosAPI.reauthFailure(data) { throw failure }
        switch http.statusCode {
        case 200..<300: return data
        case 401: throw NuphosAPI.Failure.unauthorized
        default: throw conflict(status: http.statusCode, body: String(data: data, encoding: .utf8))
        }
    }
}

/// `Plan` DTO (`api/plan-types.ts` on the desktop) — the fields the card,
/// the library list and the detail page render. Everything else is ignored.
struct Plan: Identifiable, Equatable, Hashable, Sendable {
    struct Command: Equatable, Hashable, Sendable {
        var command: String
        var description: String?
        var status: String?
        var stdout: String?
        var stderr: String?
        var exitCode: Int?
    }
    struct Job: Equatable, Hashable, Sendable {
        var title: String
        var description: String?
        var commands: [Command]
    }
    struct Step: Equatable, Hashable, Sendable {
        var title: String
        var description: String?
        var jobs: [Job]

        var commands: [Command] { jobs.flatMap(\.commands) }

        /// The desktop's `rollupPlanStatus`: failed > done > running >
        /// partial > pending; nil when the step has no commands.
        var rollupStatus: String? {
            let statuses = commands.map { $0.status ?? "pending" }
            guard !statuses.isEmpty else { return nil }
            if statuses.contains("failed") { return "failed" }
            if statuses.allSatisfy({ $0 == "done" }) { return "done" }
            if statuses.contains("running") { return "running" }
            if statuses.contains("done") { return "partial" }
            return "pending"
        }
    }
    struct Decision: Equatable, Hashable, Sendable {
        var label: String
        var value: String
    }
    struct ApprovalProgress: Equatable, Hashable, Sendable {
        var requesterApproved: Bool
        var requesterApprovalRequired: Bool
        var otherApprovals: Int
        var minimumOtherApprovals: Int
        var satisfied: Bool

        /// Approvals still missing before the gate opens.
        var remaining: Int {
            max(0, (requesterApprovalRequired && !requesterApproved ? 1 : 0) + minimumOtherApprovals - otherApprovals)
        }
    }
    struct Progress: Equatable, Hashable, Sendable {
        var done: Int
        var failed: Int
        var total: Int
        var fraction: Double { total == 0 ? 0 : Double(done) / Double(total) }
    }

    var id: String
    var teamId: String?
    var number: Int?
    var title: String
    var overview: String
    var status: String
    var steps: [Step]
    var decisions: [Decision]
    var costSummary: String?
    var costOneTime: String?
    var costMonthly: String?
    var costSavings: String?
    var riskWorstCase: String?
    var riskMitigations: [String]
    var approvalProgress: ApprovalProgress?
    var approvalCount: Int
    var executionError: String?
    var createdBy: String
    var createdAt: Date?
    var updatedAt: Date?
    /// The conversation the plan was proposed in — resume it to continue.
    var sourceConversationId: String?
    /// Legacy snapshots have no typed actions; database-change plans do.
    var hasActions: Bool

    static let lifecycleStatuses = ["proposed", "approved", "executing", "completed", "failed", "rejected", "cancelled"]

    var isActive: Bool { ["proposed", "approved", "executing"].contains(status) }
    /// The desktop's `CANCELLABLE_STATUSES` — can still be marked unplanned.
    var isCancellable: Bool { isActive }
    /// The desktop's `DISMISSED_STATUSES` — hidden from the library by default.

    /// `isPlanReadyForApproval`: steps with jobs, a cost and a risk section.
    var isReadyForApproval: Bool {
        func hasText(_ s: String?) -> Bool { !(s ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return !steps.isEmpty && steps.allSatisfy { !$0.jobs.isEmpty }
            && hasText(costSummary) && hasText(riskWorstCase) && riskMitigations.contains(where: hasText)
    }

    var displayNumber: String { number.map { "#\($0)" } ?? "#\(id)" }

    /// The desktop's `stepProgress`: a step with no commands counts as pending.
    var progress: Progress {
        let statuses = steps.map { $0.rollupStatus ?? "pending" }
        return Progress(done: statuses.filter { $0 == "done" }.count, failed: statuses.filter { $0 == "failed" }.count, total: statuses.count)
    }

    var totalJobs: Int { steps.reduce(0) { $0 + $1.jobs.count } }
    var totalCommands: Int { steps.reduce(0) { $0 + $1.commands.count } }

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoPlain = ISO8601DateFormatter()

    static func date(_ raw: String?) -> Date? {
        guard let raw else { return nil }
        return iso.date(from: raw) ?? isoPlain.date(from: raw)
    }

    init?(json: JSONValue) {
        guard let id = json["id"]?.stringValue ?? json["id"]?.numberValue.map({ String(Int($0)) }) else { return nil }
        self.id = id
        teamId = json["teamId"]?.stringValue
        number = json["number"]?.numberValue.map(Int.init)
        title = json["title"]?.stringValue ?? "Plan"
        overview = json["overview"]?.stringValue ?? ""
        status = json["status"]?.stringValue ?? "proposed"
        decisions = (json["decisions"]?.arrayValue ?? []).compactMap { d in
            if let s = d.stringValue { return Decision(label: "", value: s) }
            guard let value = d["value"]?.stringValue else { return nil }
            return Decision(label: d["label"]?.stringValue ?? "", value: value)
        }
        costSummary = json["costSummary"]?.stringValue
        costOneTime = json["costOneTime"]?.stringValue
        costMonthly = json["costMonthly"]?.stringValue
        costSavings = json["costSavings"]?.stringValue
        riskWorstCase = json["riskWorstCase"]?.stringValue
        riskMitigations = json["riskMitigations"]?.arrayValue?.compactMap(\.stringValue) ?? []
        executionError = json["executionError"]?.stringValue
        createdBy = json["createdBy"]?.stringValue ?? ""
        createdAt = Self.date(json["createdAt"]?.stringValue)
        updatedAt = Self.date(json["updatedAt"]?.stringValue)
        sourceConversationId = json["sourceConversationId"]?.stringValue
        hasActions = !(json["actions"]?.arrayValue ?? []).isEmpty
        approvalCount = json["approvals"]?.arrayValue?.count ?? 0
        steps = (json["steps"]?.arrayValue ?? []).map { s in
            Step(
                title: s["title"]?.stringValue ?? "",
                description: s["description"]?.stringValue,
                jobs: (s["jobs"]?.arrayValue ?? []).map { j in
                    Job(
                        title: j["title"]?.stringValue ?? "",
                        description: j["description"]?.stringValue,
                        commands: (j["commands"]?.arrayValue ?? []).map { c in
                            Command(
                                command: c["command"]?.stringValue ?? "",
                                description: c["description"]?.stringValue,
                                status: c["status"]?.stringValue,
                                stdout: c["stdout"]?.stringValue,
                                stderr: c["stderr"]?.stringValue,
                                exitCode: c["exitCode"]?.numberValue.map(Int.init)
                            )
                        }
                    )
                }
            )
        }
        if let ap = json["approvalProgress"] {
            let requesterApproved: Bool = ap["requesterApproved"]?.boolValue ?? false
            let requesterApprovalRequired: Bool = ap["requesterApprovalRequired"]?.boolValue ?? false
            let otherApprovals: Int = ap["otherApprovals"]?.numberValue.map(Int.init) ?? 0
            let minimumOtherApprovals: Int = ap["minimumOtherApprovals"]?.numberValue.map(Int.init) ?? 0
            let satisfied: Bool = ap["satisfied"]?.boolValue ?? false
            approvalProgress = ApprovalProgress(
                requesterApproved: requesterApproved,
                requesterApprovalRequired: requesterApprovalRequired,
                otherApprovals: otherApprovals,
                minimumOtherApprovals: minimumOtherApprovals,
                satisfied: satisfied
            )
        }
    }
}

/// `PlanApprovalRequirement` — the team policy new plans snapshot.
struct PlanApprovalRequirement: Equatable, Sendable {
    var requesterApprovalRequired: Bool
    var minimumOtherApprovals: Int

    init(requesterApprovalRequired: Bool = true, minimumOtherApprovals: Int = 0) {
        self.requesterApprovalRequired = requesterApprovalRequired
        self.minimumOtherApprovals = minimumOtherApprovals
    }

    init(json: JSONValue) {
        requesterApprovalRequired = json["requesterApprovalRequired"]?.boolValue ?? true
        minimumOtherApprovals = json["minimumOtherApprovals"]?.numberValue.map(Int.init) ?? 0
    }

    /// The desktop's policy strip copy.
    var summary: String {
        minimumOtherApprovals == 0
            ? String(localized: "Requester only")
            : minimumOtherApprovals == 1
            ? String(localized: "Requester + 1 other member")
            : String(localized: "Requester + \(minimumOtherApprovals) other members")
    }
}
