import Foundation

struct WatchScope: Equatable {
    let team: String
    let account: String
    let base: URL
    // Keep the phone's signed-in server, including any path prefix and port.
    // An isolated preview must never fall through to a live server.
    static func server(signedIn: URL, active: URL, preview: URL?) -> URL? {
        guard signedIn == active, preview == nil || signedIn == preview,
              signedIn.scheme == "https", signedIn.host?.isEmpty == false,
              signedIn.user == nil, signedIn.password == nil,
              signedIn.query == nil, signedIn.fragment == nil else { return nil }
        return signedIn
    }

    func allows(_ user: String) -> Bool { account == user && !user.isEmpty }
}

private final class RefuseRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class WatchConversationClient: DirectAPI {
    private let tenant: WatchScope
    private let session: URLSession
    private let bearer: String?
    private let consentVersion: String
    private let noRedirect = RefuseRedirects()

    init(tenant: WatchScope, bearer: String, consentVersion: String, configuration: URLSessionConfiguration = .ephemeral) {
        self.tenant = tenant
        self.bearer = bearer
        self.consentVersion = consentVersion
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 9
        configuration.timeoutIntervalForResource = 14
        self.session = URLSession(configuration: configuration)
    }
    func stop() { session.invalidateAndCancel() }
    var teamId: String { tenant.team }
    func get(_ path: String, query: [String: String]) async throws -> Data { try await call(path, query: query) }
    func post(_ path: String, body: [String: Any]) async throws -> Data {
        try await call(path, method: "POST", query: ["teamId": tenant.team],
                       body: try JSONSerialization.data(withJSONObject: body))
    }
    func patch(_ path: String, body: [String: Any]) async throws -> Data {
        try await call(path, method: "PATCH", query: ["teamId": tenant.team],
                       body: try JSONSerialization.data(withJSONObject: body))
    }
    deinit { session.invalidateAndCancel() }

    private func call(_ path: String, method: String = "GET", query: [String: String] = [:],
                      body: Data? = nil) async throws -> Data {
        var url = URLComponents(url: tenant.base.appending(path: path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { url.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        guard let destination = url.url, destination.host == tenant.base.host, destination.scheme == "https"
        else { throw LiveProblem.configuration }
        var request = URLRequest(url: destination)
        request.httpMethod = method
        guard let bearer, !bearer.isEmpty else { throw LiveProblem.login }
        request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "development"
        request.setValue("nuphos-ios-watch/" + version, forHTTPHeaderField: "X-Atlas-Client")
        request.setValue(consentVersion, forHTTPHeaderField: "X-Nuphos-AI-Consent-Version")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        try Task.checkCancellation()
        let (bytes, response) = try await session.data(for: request, delegate: noRedirect)
        guard let http = response as? HTTPURLResponse, http.url == destination else { throw LiveProblem.service }
        if (200..<300).contains(http.statusCode) { return bytes }
        switch http.statusCode {
        case 401: throw LiveProblem.login
        case 403: throw LiveProblem.denied
        case 409 where path.hasSuffix("/answer"): throw LiveProblem.outdated
        case 404, 410: throw LiveProblem.changed
        default: throw LiveProblem.service
        }
    }

    func checkConsent() async throws {
        struct Consent: Decodable { let accepted: Bool; let version: String }
        let status = try JSONDecoder().decode(Consent.self, from: await call("auth/ai-consent"))
        guard status.accepted && status.version == consentVersion else { throw LiveProblem.consent }
    }

    struct Listing: Decodable {
        let conversations: [DirectChat]
        let nextCursor: String?
        let hasMore: Bool
    }

    func choices(account: String, cursor: String?) async throws -> ([DirectSelection], String?) {
        guard tenant.allows(account) else { throw LiveProblem.identity }
        var q = ["teamId": tenant.team, "kind": "channel", "scope": "mine",
                 "archived": "exclude", "limit": "50", "sort": "activity"]
        q["cursor"] = cursor
        let rows = try JSONDecoder().decode(Listing.self, from: await call("agent/conversations", query: q))
        let options = rows.conversations.compactMap {
            DirectSelection(row: $0, team: tenant.team, account: account, access: .send)
        }
        return (options, rows.hasMore && rows.nextCursor != cursor ? rows.nextCursor : nil)
    }

    // Phone-only cursors distinguish the two disjoint membership scopes.
    // Do not query team-wide visibility or put server cursors on the watch.
    func groups(account: String, cursor: String?, policy: GroupPolicy.Access,
                valid: () -> Bool) async throws -> ([DirectSelection], String?) {
        guard policy != .off, tenant.allows(account), valid() else { throw LiveProblem.denied }
        var shared = cursor?.hasPrefix("shared:") == true
        var after = cursor.map { String($0.dropFirst(shared ? 7 : 5)) }
        if after == "" { after = nil }
        var result: [DirectSelection] = []
        var continuation: String?
        for _ in 0..<4 {
            guard valid() else { throw LiveProblem.changed }
            var q = ["teamId": tenant.team, "kind": "channel", "scope": shared ? "shared" : "mine",
                     "archived": "exclude", "limit": "25", "sort": "activity"]
            q["cursor"] = after
            let rows = try JSONDecoder().decode(Listing.self, from: await call("agent/conversations", query: q))
            guard valid() else { throw LiveProblem.changed }
            result += rows.conversations.compactMap {
                DirectSelection(group: $0, team: tenant.team, account: account, policy: policy)
            }
            if rows.hasMore {
                guard let next = rows.nextCursor, !next.isEmpty, next != after else { throw LiveProblem.service }
                after = next
            } else if !shared {
                shared = true
                after = nil
            } else {
                return (result, nil)
            }
            continuation = (shared ? "shared:" : "mine:") + (after ?? "")
            if !result.isEmpty && (after != nil || result.count >= 25) { break }
        }
        return (result, continuation)
    }

    func detail(_ channel: String, tail: Int?) async throws -> DirectChat {
        guard UUID(uuidString: channel) != nil else { throw LiveProblem.changed }
        var q = ["teamId": tenant.team, "runtimeState": "omit"]
        if let tail {
            if tail == 0 { q["messages"] = "omit" }
            else { q["tail"] = String(tail) }
        }
        let data = try await call("agent/conversations/" + channel, query: q)
        return try JSONDecoder().decode(DirectChat.self, from: data)
    }

    func deliver(_ body: DirectSelection.Body, channel: String) async throws -> String {
        guard UUID(uuidString: channel) != nil else { throw LiveProblem.changed }
        struct Receipt: Decodable { let id: String }
        do {
            let data = try await call("agent/conversations/" + channel + "/channel-messages",
                                      method: "POST", query: ["teamId": tenant.team], body: JSONEncoder().encode(body))
            return try JSONDecoder().decode(Receipt.self, from: data).id
        } catch let problem as LiveProblem where [.login, .denied, .changed].contains(problem) {
            throw problem
        } catch { throw LiveProblem.delivery }
    }
}

extension WatchConversationClient {
    func pending(for selection: DirectSelection, valid: () -> Bool) async throws -> PhoneQuestions {
        guard tenant.team == selection.team, tenant.allows(selection.account),
              UUID(uuidString: selection.bot) != nil else { throw LiveProblem.usePhone }
        var params = ["teamId": tenant.team, "scope": "mine", "pendingDecision": "true",
                      "limit": "100", "includeOnboarding": "true", "sort": "activity", "archived": "exclude"]
        var cursors = Set<String>()
        for _ in 0..<10 {
            guard valid() else { throw LiveProblem.changed }
            let bytes = try await call("agent/conversations", query: params)
            guard valid() else { throw LiveProblem.changed }
            guard let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  let rows = value["conversations"] as? [[String: Any]]
            else { throw LiveProblem.service }
            let matches = rows.filter { $0["sessionId"] as? String == selection.bot }
            guard matches.count <= 1 else { throw LiveProblem.usePhone }
            if let row = matches.first { return try PhoneQuestions.parse(row, for: selection) }
            guard value["hasMore"] as? Bool == true else {
                return PhoneQuestions(entries: [], onPhone: false)
            }
            guard let next = value["nextCursor"] as? String, !next.isEmpty, cursors.insert(next).inserted
            else { throw LiveProblem.usePhone }
            params["cursor"] = next
        }
        throw LiveProblem.usePhone
    }

    func respond(to entry: PhoneQuestions.Entry, selection: DirectSelection, indices: [Int]) async throws {
        guard tenant.team == selection.team, tenant.allows(selection.account),
              UUID(uuidString: selection.bot) != nil, selection.access == .send,
              PhoneQuestions.validID(entry.request), let choices = entry.card.picks(indices)
        else { throw LiveProblem.outdated }
        let path = "agent/conversations/" + selection.bot + "/decisions/" + entry.request + "/answer"
        let body = try JSONEncoder().encode(["choices": choices])
        try Task.checkCancellation()
        do {
            let data = try await call(path, method: "POST", query: ["teamId": tenant.team], body: body)
            struct Receipt: Decodable { let ok: Bool }
            guard try JSONDecoder().decode(Receipt.self, from: data).ok else { throw LiveProblem.uncertain }
        } catch let e as LiveProblem where [.outdated, .login, .denied, .changed].contains(e) {
            throw e
        } catch { throw LiveProblem.uncertain }
    }
}
