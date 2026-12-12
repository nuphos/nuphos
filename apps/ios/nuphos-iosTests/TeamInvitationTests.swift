import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

/// A row of `GET /invitations` is pending until it is accepted or rejected, and offers the team it
/// names to the lists that show a team.
enum TeamInvitationTests {
    private static func decode(_ json: String) throws -> TeamInvitation {
        try JSONDecoder().decode(TeamInvitation.self, from: Data(json.utf8))
    }

    @Test static func run() throws {
        let open = try decode(#"{"id":"i1","teamId":"t1","team":{"id":"t1","name":"Pied Piper","avatarUrl":"https://example.com/a.png"},"role":"EDITOR"}"#)
        check(open.isPending, "An invitation with no answer is pending")
        check(open.asTeam == Team(id: "t1", name: "Pied Piper", avatarUrl: "https://example.com/a.png"), "It offers its team to a team row")
        check(!(try decode(#"{"id":"i2","teamId":"t1","acceptedAt":"2026-12-02T09:00:00.000Z"}"#).isPending), "An accepted invitation is not pending")
        check(!(try decode(#"{"id":"i3","teamId":"t1","rejectedAt":"2026-12-03T09:00:00.000Z"}"#).isPending), "A rejected invitation is not pending")
        check(try decode(#"{"id":"i4","teamId":"t9"}"#).teamName.isEmpty, "A deleted team leaves no name")
    }

    @Test static func detailNamesTheRoleAndHowLongAgo() throws {
        let now = Date(timeIntervalSince1970: 1_796_115_600 + 2 * 86_400)
        let both = try decode(#"{"id":"i1","teamId":"t1","role":"EDITOR","invitedAt":"2026-12-01T09:00:00.000Z"}"#)
        check(TeamInvitationText.detail(for: both, now: now) == "Editor · invited 2 days ago", "Role first: \(String(describing: TeamInvitationText.detail(for: both, now: now)))")
        check(TeamInvitationText.detail(for: try decode(#"{"id":"i2","teamId":"t1","role":"VIEWER"}"#)) == "Viewer", "Role alone")
        check(TeamInvitationText.detail(for: try decode(#"{"id":"i3","teamId":"t1"}"#)) == nil, "Nothing known, nothing shown")
    }
}
