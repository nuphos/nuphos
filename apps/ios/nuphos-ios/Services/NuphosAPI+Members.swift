import Foundation

/// A team's people: who is in it, who it has invited, and the changes an administrator makes to
/// either. A refusal comes back as `AgentChatAPI.Conflict.other` with the backend's code.
extension NuphosAPI {
    /// A successful invitation call still says whether the email was delivered (`emailSent`); a missing field counts as delivered.
    private struct EmailDelivery: Decodable {
        let emailSent: Bool?
        var delivered: Bool { emailSent ?? true }
    }

    /// `GET /teams/:id/invitations`: the invitations still waiting for an answer, newest first.
    static func sentInvitations(token: String, teamId: String) async throws -> [SentInvitation] {
        struct Envelope: Decodable { let invitations: [SentInvitation]? }
        let envelope: Envelope = try await WorkspaceAPI.request("teams/\(teamId)/invitations", token: token)
        return (envelope.invitations ?? []).filter(\.isPending)
    }

    /// `POST /teams/:id/invitations`. 409 `invitation_already_exists` when that email is already invited.
    /// Returns whether the email went out: the invitation exists either way.
    @discardableResult
    static func invite(token: String, teamId: String, email: String, role: TeamRole) async throws -> Bool {
        let sent: EmailDelivery = try await WorkspaceAPI.request(
            "teams/\(teamId)/invitations", token: token, method: "POST",
            body: .object(["inviteeEmail": .string(email), "role": .string(role.rawValue)])
        )
        return sent.delivered
    }

    /// `POST /teams/:id/invitations/:id/resend`. 429 `resend_too_soon` within five minutes of the last email.
    @discardableResult
    static func resendInvitation(token: String, teamId: String, id: String) async throws -> Bool {
        let sent: EmailDelivery = try await WorkspaceAPI.request(
            "teams/\(teamId)/invitations/\(id)/resend", token: token, method: "POST", body: .object([:])
        )
        return sent.delivered
    }

    /// `DELETE /teams/:id/invitations/:id` withdraws a pending invitation.
    static func cancelInvitation(token: String, teamId: String, id: String) async throws {
        let _: JSONValue = try await WorkspaceAPI.request(
            "teams/\(teamId)/invitations/\(id)", token: token, method: "DELETE"
        )
    }

    /// `PATCH /teams/:id/members/:id`.
    static func setRole(token: String, teamId: String, memberId: String, role: TeamRole) async throws {
        let _: JSONValue = try await WorkspaceAPI.request(
            "teams/\(teamId)/members/\(memberId)", token: token, method: "PATCH",
            body: .object(["role": .string(role.rawValue)])
        )
    }

    /// `DELETE /teams/:id/members/:id` answers 204 with no body.
    static func removeMember(token: String, teamId: String, memberId: String) async throws {
        _ = try await AgentChatAPI.send("DELETE", "teams/\(teamId)/members/\(memberId)", token: token, body: JSONValue?.none)
    }

    /// `POST /teams/:id/leave` answers 204 with no body.
    static func leaveTeam(token: String, teamId: String) async throws {
        _ = try await AgentChatAPI.send("POST", "teams/\(teamId)/leave", token: token, body: JSONValue?.none)
    }
}
