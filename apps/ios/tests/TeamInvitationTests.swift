import Foundation

private func check(_ condition: Bool, _ message: String) {
    if !condition { print("FAIL: \(message)"); exit(1) }
}

/// What the backend was asked, as "METHOD /path".
nonisolated(unsafe) private var requests: [String] = []

/// An account with four invitations: one pending, one accepted, one rejected, and one pending to a
/// team that is gone (it has no `team`). Answering the one named `gone` finds it answered meanwhile.
private final class InvitationsBackend: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        requests.append("\(request.httpMethod ?? "GET") \(url.path)")
        var status = 200
        var body = #"{"invitation":{"id":"i1"}}"#
        if request.httpMethod == "GET" {
            body = #"""
                {"invitations":[
                  {"id":"i1","teamId":"t1","team":{"id":"t1","name":"Pied Piper","avatarUrl":null},"role":"EDITOR","invitedAt":"2026-12-01T09:00:00.000Z"},
                  {"id":"i2","teamId":"t2","team":{"id":"t2","name":"Hooli"},"role":"VIEWER","acceptedAt":"2026-12-02T09:00:00.000Z"},
                  {"id":"i3","teamId":"t3","role":"EDITOR","rejectedAt":"2026-12-03T09:00:00.000Z"},
                  {"id":"i4","teamId":"t4","role":"EDITOR","invitedAt":"2026-12-04T09:00:00.000Z"}]}
                """#
        } else if url.path.contains("/gone/") {
            status = 404
            body = #"{"error":{"code":"invitation_not_found","message":"Invitation not found"}}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Only an invitation nobody has answered is listed, and accepting or rejecting one posts to its own
/// route, with a 404 coming back as the code the Home list treats as already answered.
@main
enum TeamInvitationTests {
    @MainActor
    static func main() async {
        URLProtocol.registerClass(InvitationsBackend.self)
        do {
            let pending = try await NuphosAPI.pendingInvitations(token: "token")
            check(pending.map(\.id) == ["i1"], "Only the unanswered invitation to a team that exists is pending: \(pending.map(\.id))")
            check(pending.first?.teamName == "Pied Piper" && pending.first?.asTeam.id == "t1", "The team's name and id come with it")
            check(pending.first?.asTeam.avatarUrl == nil, "A null avatar stays none")

            try await NuphosAPI.answerInvitation(token: "token", id: "i1", accept: true)
            try await NuphosAPI.answerInvitation(token: "token", id: "i1", accept: false)
            check(requests == ["GET /invitations", "POST /invitations/i1/accept", "POST /invitations/i1/reject"], "Requests: \(requests)")

            do {
                try await NuphosAPI.answerInvitation(token: "token", id: "gone", accept: true)
                check(false, "An answered invitation was accepted")
            } catch AgentChatAPI.Conflict.other(let code, _, let status) {
                check(code == "invitation_not_found" && status == 404, "The 404 lost its code: \(code ?? "none") \(status)")
            }
        } catch {
            check(false, "Unexpected error: \(error)")
        }
        let nameless = try? JSONDecoder().decode(TeamInvitation.self, from: Data(#"{"id":"i9","teamId":"t9"}"#.utf8))
        check(nameless?.isPending == true && nameless?.teamName == "", "A row without a team or a role still decodes, pending")
        let dated = try? JSONDecoder().decode(TeamInvitation.self, from: Data(#"{"id":"i9","teamId":"t9","invitedAt":"2026-12-01T09:00:00.000Z"}"#.utf8))
        check(dated?.invitedDate == Date(timeIntervalSince1970: 1_796_115_600), "invitedAt reads as a date: \(String(describing: dated?.invitedDate))")
        let plain = try? JSONDecoder().decode(TeamInvitation.self, from: Data(#"{"id":"i9","teamId":"t9","invitedAt":"2026-12-01T09:00:00Z"}"#.utf8))
        check(plain?.invitedDate == dated?.invitedDate, "invitedAt without fractions reads too")
        check(nameless?.invitedDate == nil, "No invitedAt leaves no date")
        print("Team invitations passed")
    }
}
