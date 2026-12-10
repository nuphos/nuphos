import Foundation

/// What a member may do in a team, as the backend names it.
enum TeamRole: String, CaseIterable, Identifiable, Sendable {
    case administrator = "ADMINISTRATOR"
    case editor = "EDITOR"
    case viewer = "VIEWER"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .administrator: String(localized: "Administrator")
        case .editor: String(localized: "Editor")
        case .viewer: String(localized: "Viewer")
        }
    }

    /// A role the backend sent that this build does not know reads as the most limited one.
    static func named(_ raw: String?) -> TeamRole { raw.flatMap(TeamRole.init(rawValue:)) ?? .viewer }
}

/// `GET /teams/:id/invitations` row: an invitation this team sent to an email.
struct SentInvitation: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let inviteeEmail: String
    let role: String?
    let acceptedAt: String?
    let rejectedAt: String?

    var isPending: Bool { acceptedAt == nil && rejectedAt == nil }
}

/// What a person is told when a team change is refused. The backend sends the reason as a code, so the
/// words are ours and read the same in every language the app speaks.
enum TeamRosterError {
    static func message(for error: Error) -> String {
        guard case AgentChatAPI.Conflict.other(let code, let message, _) = error else { return error.localizedDescription }
        switch code {
        case "cannot_change_owner_role": return String(localized: "The owner's role can't be changed.")
        case "cannot_change_self_role": return String(localized: "You can't change your own role.")
        case "cannot_remove_last_admin": return String(localized: "A team needs at least one administrator.")
        case "cannot_remove_owner": return String(localized: "The owner can't be removed from the team.")
        case "cannot_remove_self": return String(localized: "You can't remove yourself. Leave the team instead.")
        case "cannot_leave_as_owner": return String(localized: "The owner can't leave the team. Transfer ownership first.")
        case "cannot_leave_as_last_admin": return String(localized: "You're the only administrator. Make someone else an administrator first.")
        case "invitation_already_exists": return String(localized: "That email already has a pending invitation.")
        case "invitation_not_found": return String(localized: "That invitation was already answered or cancelled.")
        case "member_not_found": return String(localized: "That person is no longer in the team.")
        case "resend_too_soon": return String(localized: "This invitation was just sent. Try again in a few minutes.")
        case "forbidden": return String(localized: "Only team administrators can do that.")
        default: return message
        }
    }

    /// The people or invitations the team now has differ from what was shown: read them again.
    static func isStale(_ error: Error) -> Bool {
        guard case AgentChatAPI.Conflict.other(let code, _, _) = error else { return false }
        return code == "invitation_not_found" || code == "member_not_found"
    }
}
