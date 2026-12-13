import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

/// A pending invitation is one nobody has answered, a role the app does not know reads as the most
/// limited, and every code the backend refuses a change with has words of its own.
enum TeamMembersTests {
    private static func invitation(_ json: String) throws -> SentInvitation {
        try JSONDecoder().decode(SentInvitation.self, from: Data(json.utf8))
    }

    private static func refusal(_ code: String) -> Error {
        AgentChatAPI.Conflict.other(code: code, message: "server words", status: 409)
    }

    @Test static func run() throws {
        check(try invitation(#"{"id":"v1","inviteeEmail":"a@example.com","role":"EDITOR"}"#).isPending, "An unanswered invitation is pending")
        check(!(try invitation(#"{"id":"v2","inviteeEmail":"a@example.com","acceptedAt":"2026-12-02T09:00:00.000Z"}"#).isPending), "An accepted one is not")
        check(!(try invitation(#"{"id":"v3","inviteeEmail":"a@example.com","rejectedAt":"2026-12-02T09:00:00.000Z"}"#).isPending), "A rejected one is not")

        check(TeamRole.named("ADMINISTRATOR") == .administrator && TeamRole.named("SUPERUSER") == .viewer, "An unknown role reads as Viewer")
        let codes = ["cannot_change_owner_role", "cannot_change_self_role", "cannot_remove_last_admin", "cannot_remove_owner", "cannot_remove_self",
                     "cannot_leave_as_owner", "cannot_leave_as_last_admin", "invitation_already_exists", "invitation_not_found",
                     "member_not_found", "resend_too_soon", "forbidden"]
        for code in codes {
            check(TeamRosterError.message(for: refusal(code)) != "server words", "\(code) has no words of its own")
        }
        check(TeamRosterError.message(for: refusal("something_new")) == "server words", "An unknown code shows the server's words")
        check(TeamRosterError.isStale(refusal("member_not_found")) && TeamRosterError.isStale(refusal("invitation_not_found")), "A missing row means the list is old")
        check(!TeamRosterError.isStale(refusal("resend_too_soon")), "Waiting is not a stale list")
    }
}
