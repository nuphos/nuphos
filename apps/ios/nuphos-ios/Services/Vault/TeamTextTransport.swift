import Foundation

/// Seals what the app sends to a conversation of an end-to-end encrypted team and opens what it reads
/// (nuphos/nuphos#7149), so nothing above the network ever sees an envelope. Without the team key a send is
/// refused here.
nonisolated enum TeamTextTransport {
    /// An answer as the server would refuse it, so the composer keeps its words and nothing is sent again.
    struct Refused: Error {
        let status: Int
        let body: Data

        init(status: Int, body: Data) { (self.status, self.body) = (status, body) }

        init(_ message: String) {
            let error = ["error": ["code": "team_key_missing", "message": message]]
            self.init(status: 422, body: (try? JSONSerialization.data(withJSONObject: error)) ?? Data())
        }
    }

    /// A conversation's request; `action` is what follows its id, `chat` for a turn, or `new` for a Bot or a chat.
    /// Settings for a computer's `agent`, or its sign-in's answer, have the computer for `sessionId` and its request for
    /// `action`.
    private struct Route {
        let sessionId: String?
        let action: String
        let seals: Bool
        var agent: String?

        init?(_ request: URLRequest) {
            guard let all = request.url?.pathComponents else { return nil }
            if request.httpMethod == "POST", all.suffix(2) == ["login", "code"], all.count > 3, all[all.count - 4] == "agent-runtimes" {
                // `local_<owner>_<device>[_<provider>[_<instance>]]`; without a provider it is Claude Code.
                let runtime = all[all.count - 3].split(separator: "_").map(String.init)
                guard runtime.count > 2 else { return nil }
                (sessionId, action, agent, seals) = (runtime[2], "answerSignIn", runtime.count > 3 ? runtime.last : "claude-code", true)
                return
            }
            let path = all.drop(while: { $0 != "agent" }).dropFirst().map { $0 }
            if path == ["chat"] {
                (sessionId, action) = (nil, "chat")
            } else if path == ["bots"] || path == ["channels"] {
                (sessionId, action) = (nil, "new")
            } else if let settings = Self.settings(request.httpMethod, path) {
                (sessionId, action, agent, seals) = (path[1], settings, path[3], true)
                return
            } else {
                guard path.first == "conversations", !path.contains("attachments") else { return nil }
                // A chat read through a Bot in it: its words are sealed for the chat, not for the Bot.
                let throughBot = path.count > 3 && path[2] == "guest-chats"
                sessionId = throughBot ? path[3] : path.count > 1 ? path[1] : nil
                action = path.count > 2 ? (path[2] == "decisions" ? path[path.count - 1] : path[2]) : ""
            }
            seals = switch action {
            case "chat", "new", "steer", "channel-messages", "answer", "resolve": request.httpMethod == "POST"
            case "transcript": request.httpMethod == "PUT"
            case "title", "instructions": request.httpMethod == "PATCH"
            default: false
            }
        }

        /// What a computer calls the request that brings it settings, if `path` does.
        private static func settings(_ method: String?, _ path: [String]) -> String? {
            guard path.first == "devices", path.count > 3, path[2] == "agents" else { return nil }
            return switch (method, Array(path[4...])) {
            case ("PUT", []) where path[3] == "custom": "setCustomAgent"
            case ("PUT", ["custom-provider"]): "setCustomProvider"
            case ("POST", ["custom-provider", "check"]): "checkCustomProvider"
            default: nil
            }
        }
    }

    typealias Send = @MainActor (URLRequest) async throws -> (Data, URLResponse)

    /// Posted on the main actor when the backend refuses a request until the account accepts the AI data notice.
    static let noticeRequired = Notification.Name("ai.nuphos.notice-required")

    /// Posts `noticeRequired` when an answer names the notice. A 403 without `data` counts too: a refused socket drops its body.
    @MainActor static func checkNotice(_ status: Int?, _ data: Data? = nil) {
        guard status == 403, data.map({ NuphosAPI.errorCode($0).code == "ai_consent_required" }) ?? true else { return }
        NotificationCenter.default.post(name: noticeRequired, object: nil)
    }

    /// `send` for a request that may carry a conversation's text.
    static func data(
        for request: URLRequest, send: @escaping Send = { try await URLSession.shared.data(for: $0) }
    ) async throws -> (Data, URLResponse) {
        do {
            let (data, response) = try await send(sealed(request, send: send))
            await checkNotice((response as? HTTPURLResponse)?.statusCode, data)
            return (try await opened(data, for: request, send: send), response)
        } catch let refused as Refused {
            let response = HTTPURLResponse(
                url: request.url!, statusCode: refused.status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            return (refused.body, response)
        }
    }

    /// The request to send in its place: the same one, unless it takes text to a team that encrypts.
    @concurrent static func sealed(
        _ request: URLRequest, send: Send = { try await URLSession.shared.data(for: $0) }
    ) async throws -> URLRequest {
        guard let route = Route(request), route.seals, let data = request.httpBody,
              let body = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return request }
        // Without its team, whether to seal a send is unknown.
        guard let teamId = teamId(request) ?? body["teamId"] as? String else { throw Refused(TeamKeys.Missing.failed.send) }
        guard try await encrypts(teamId, asking: request, send: send) else { return request }
        // A sentence standing for a message this device could not open must not replace it.
        if String(decoding: data, as: UTF8.self).contains(TeamText.unreadable) { throw Refused(TeamKeys.Missing.failed.send) }
        let held = await TeamKeys.shared.keys(teamId, versions: [], sending: true)
        if let missing = held.missing { throw Refused(missing.send) }
        let text = TeamText(teamId: teamId, keys: held.keys)
        var sent = request
        let sessionId = route.sessionId ?? body["id"] as? String ?? ""
        let sealed = if let agent = route.agent { try sealSettings(body, text, sessionId, route.action, agent) } else {
            try seal(body, route.action, text, sessionId)
        }
        sent.httpBody = try JSONSerialization.data(withJSONObject: sealed, options: .withoutEscapingSlashes)
        return sent
    }

    /// The server reads only the team, the label the computer is listed with, and which sign-in is answered.
    private static func sealSettings(
        _ body: [String: Any], _ text: TeamText, _ deviceId: String, _ request: String, _ agent: String
    ) throws -> [String: Any] {
        var sent = body.filter { ["teamId", "label", "attemptId"].contains($0.key) }
        let value = body.filter { sent[$0.key] == nil }
        sent["sealed"] = try text.sealSettings(value, for: deviceId, request, agent: agent)
        return sent
    }

    /// The options the server writes on a card and acts on (`apps/backend/src/lib/agent/tools-skilled/server-options.ts`).
    private static let serverOptions: Set = ["I'm done", "Skip", "Approve", "Cancel"]

    private static func seal(_ body: [String: Any], _ action: String, _ text: TeamText, _ sessionId: String) throws -> [String: Any] {
        func words(_ value: Any?) throws -> Any? {
            guard let plain = value as? String, !plain.isEmpty else { return value }
            return try text.seal(plain, in: sessionId)
        }
        var sealed = body
        if let messages = body["messages"] as? [Any] {
            sealed["messages"] = try messages.map { try text.sealMessage($0, in: sessionId) }
        }
        if let title = body["title"] as? String, !title.isEmpty {
            // One made from the history can be a whole message.
            sealed["title"] = try text.sealName(action == "transcript" ? String(decoding: title.utf16.prefix(120), as: UTF16.self) : title)
        }
        if let instructions = body["instructions"] as? String, !instructions.isEmpty {
            sealed["instructions"] = try text.sealName(instructions)
        }
        sealed["reason"] = try words(body["reason"])
        // The server records what was picked as one text, so it leaves as one.
        func answer(_ said: [String: Any]) throws -> [String: Any] {
            var said = said
            let picked = said["choices"] as? [String] ?? []
            if (said["text"] as? String ?? "").isEmpty, !picked.isEmpty {
                if picked.count == 1, serverOptions.contains(picked[0]) { return said }
                said["text"] = picked.joined(separator: ", ")
            }
            said["choices"] = nil
            said["text"] = try words(said["text"])
            return said
        }
        sealed = try answer(sealed)
        if let questions = body["questions"] as? [Any] {
            sealed["questions"] = try questions.map { one -> Any in
                guard let question = one as? [String: Any] else { return one }
                return try answer(question)
            }
        }
        return sealed
    }

    /// What a request answered, with every sealed text in it opened. Also one event of a stream. Anyone can type
    /// an envelope, so one says nothing about the team: only the team's own state does.
    @concurrent static func opened(
        _ data: Data, for request: URLRequest, send: Send = { try await URLSession.shared.data(for: $0) }
    ) async throws -> Data {
        let route = Route(request)
        let isConversation = route.map { $0.action != "new" && $0.agent == nil } ?? false
        var data = data
        if isConversation, data.range(of: Data(TeamText.unreadable.utf8)) != nil {
            data = Data(TeamText.unmarked(String(decoding: data, as: UTF8.self)).utf8)
        }
        let versions = TeamText.versions(in: data)
        guard !versions.isEmpty else { return data }
        guard isConversation || holdsNames(data, answering: request),
              let value = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else { return data }
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        guard let teamId = teamId(request) ?? body?["teamId"] as? String else { return data }
        guard try await encrypts(teamId, asking: request, send: send) else { return data }
        let held = await TeamKeys.shared.keys(teamId, versions: versions)
        let text = TeamText(
            teamId: teamId, keys: held.keys, noKey: (held.missing ?? .noAccess).read,
            elsewhere: String(localized: "Can’t decrypt this message on this device. It was not sealed for this conversation."))
        let opened = text.open(value, in: isConversation ? route?.sessionId ?? body?["id"] as? String ?? "" : nil)
        return (try? JSONSerialization.data(withJSONObject: opened, options: [.fragmentsAllowed, .withoutEscapingSlashes])) ?? data
    }

    /// Whether an answer outside a conversation has titles or names to open. The vault's own requests are how the
    /// key is read, and a file stays as it is.
    private static func holdsNames(_ data: Data, answering request: URLRequest) -> Bool {
        guard let path = request.url?.pathComponents, !path.contains("vault"), !path.contains("attachments") else { return false }
        return data.range(of: Data(TeamText.named.utf8)) != nil
    }

    private static func teamId(_ request: URLRequest) -> String? {
        guard let url = request.url else { return nil }
        let asked = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "teamId" }?.value
        return asked ?? url.pathComponents.drop(while: { $0 != "teams" }).dropFirst().first
    }

    /// The team's own state, asked for until it is known to encrypt. Nothing is sent or opened when it cannot be told.
    private static func encrypts(_ teamId: String, asking request: URLRequest, send: Send) async throws -> Bool {
        if await TeamKeys.shared.encrypts(teamId) { return true }
        guard var url = request.url, let route = url.pathComponents.firstIndex(where: { ["agent", "teams"].contains($0) }) else { throw URLError(.badURL) }
        for _ in route..<url.pathComponents.count { url.deleteLastPathComponent() }
        url.append(path: "teams/\(teamId)")
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        parts?.query = nil
        guard let team = parts?.url else { throw URLError(.badURL) }
        var ask = request
        ask.url = team
        ask.httpMethod = "GET"
        ask.httpBody = nil
        ask.setValue(nil, forHTTPHeaderField: "content-type")
        ask.setValue("application/json", forHTTPHeaderField: "accept")
        let (data, response) = try await send(ask)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            await checkNotice(status, data)
            throw Refused(status: status, body: data)
        }
        guard let reply = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw URLError(.cannotParseResponse) }
        guard (reply["encryption"] as? [String: Any])?["state"] as? String ?? "off" != "off" else { return false }
        await TeamKeys.shared.markEncrypted(teamId)
        return true
    }
}
