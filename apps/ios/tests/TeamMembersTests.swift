import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// What the backend was asked, as "METHOD /path" with the JSON body when there is one.
nonisolated(unsafe) private var requests: [String] = []

/// A team with two pending and one accepted invitation. Anything addressed to `refused` is turned
/// down with the code that route answers; leaving and removing answer 204 with no body.
private final class MembersBackend: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let method = request.httpMethod ?? "GET"
        var body = ""
        if let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                data.append(buffer, count: n)
            }
            stream.close()
            body = String(decoding: data, as: UTF8.self)
        }
        requests.append("\(method) \(url.path)\(body.isEmpty ? "" : " " + body)")
        var status = 200
        var json = #"{"invitation":{"id":"v1"}}"#
        if url.path.hasSuffix("/invitations"), method == "GET" {
            json = #"""
                {"invitations":[
                  {"id":"v1","inviteeEmail":"a@example.com","role":"EDITOR"},
                  {"id":"v2","inviteeEmail":"b@example.com","role":"VIEWER","rejectedAt":"2026-12-02T09:00:00.000Z"},
                  {"id":"v3","inviteeEmail":"c@example.com","role":"VIEWER"}]}
                """#
        } else if url.path.hasSuffix("/invitations"), method == "POST" {
            json = #"{"invitation":{"id":"v4"},"emailSent":false}"#
        } else if url.path.contains("/refused") {
            status = 409
            json = #"{"error":{"code":"cannot_remove_last_admin","message":"Last admin"}}"#
        } else if url.path.contains("/members/") && method == "DELETE" || url.path.hasSuffix("/leave") {
            status = 204
            json = ""
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Each change goes to its own route with the body the backend reads, the ones that answer 204 do not
/// fail on the empty body, only the invitations still waiting are listed, and a refusal keeps its code
/// so the screen can say why in words.
@main
enum TeamMembersTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(MembersBackend.self)
        do {
            let sent = try await NuphosAPI.sentInvitations(token: "token", teamId: "t1")
            check(sent.map(\.id) == ["v1", "v3"], "Only unanswered invitations are listed: \(sent.map(\.id))")

            let delivered = try await NuphosAPI.invite(token: "token", teamId: "t1", email: "d@example.com", role: .viewer)
            check(!delivered, "An invitation whose email was not sent said it was")
            let resent = try await NuphosAPI.resendInvitation(token: "token", teamId: "t1", id: "v1")
            check(resent, "A response without emailSent counts as delivered")
            try await NuphosAPI.cancelInvitation(token: "token", teamId: "t1", id: "v1")
            try await NuphosAPI.setRole(token: "token", teamId: "t1", memberId: "m2", role: .administrator)
            try await NuphosAPI.removeMember(token: "token", teamId: "t1", memberId: "m2")
            try await NuphosAPI.leaveTeam(token: "token", teamId: "t1")
            check(requests.count == 7 && requests[0] == "GET /teams/t1/invitations", "Requests: \(requests)")
            check(requests[1].hasPrefix("POST /teams/t1/invitations ") && requests[1].contains(#""inviteeEmail":"d@example.com""#) && requests[1].contains(#""role":"VIEWER""#), "Invite body: \(requests[1])")
            check(Array(requests[2...]).map { $0.components(separatedBy: " {").first ?? $0 } == [
                "POST /teams/t1/invitations/v1/resend", "DELETE /teams/t1/invitations/v1", "PATCH /teams/t1/members/m2",
                "DELETE /teams/t1/members/m2", "POST /teams/t1/leave"], "Routes: \(requests)")
            check(requests[4].contains(#""role":"ADMINISTRATOR""#), "Role body: \(requests[4])")

            do {
                try await NuphosAPI.removeMember(token: "token", teamId: "t1", memberId: "refused")
                check(false, "A refused removal went through")
            } catch {
                guard case AgentChatAPI.Conflict.other(let code, _, let status) = error else { return check(false, "Lost the error: \(error)") }
                check(code == "cannot_remove_last_admin" && status == 409, "The refusal lost its code: \(code ?? "none") \(status)")
                check(TeamRosterError.message(for: error) == "A team needs at least one administrator.", "The code has no words: \(TeamRosterError.message(for: error))")
                check(!TeamRosterError.isStale(error), "A refusal is not a stale list")
            }
        } catch {
            check(false, "Unexpected error: \(error)")
        }
        check(TeamRole.named("EDITOR") == .editor && TeamRole.named("OWNER") == .viewer && TeamRole.named(nil) == .viewer, "An unknown role reads as the most limited")
        print("Team members passed")
    }
}
