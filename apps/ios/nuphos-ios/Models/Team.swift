import Foundation

/// `GET /teams` row (`AtlasTeam` on the desktop). Only what the app reads.
struct Team: Codable, Identifiable, Equatable, Hashable, Sendable {
    let id: String
    let name: String
    let avatarUrl: String?
    let isOwner: Bool?
    /// The caller's membership role (`ADMINISTRATOR` / `EDITOR` / `VIEWER`).
    let role: String?
    /// Nil when the team does not encrypt.
    let encryption: Encryption?

    struct Encryption: Codable, Hashable, Sendable { let state: String }

    var isAdministrator: Bool { role == "ADMINISTRATOR" || isOwner == true }
    var canEdit: Bool { role == "ADMINISTRATOR" || role == "EDITOR" || isOwner == true }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        avatarUrl = try c.decodeIfPresent(String.self, forKey: .avatarUrl)
        isOwner = try c.decodeIfPresent(Bool.self, forKey: .isOwner)
        role = try c.decodeIfPresent(String.self, forKey: .role)
        encryption = try c.decodeIfPresent(Encryption.self, forKey: .encryption).flatMap { $0.state == "off" ? nil : $0 }
    }

    init(id: String, name: String, avatarUrl: String? = nil, isOwner: Bool? = nil, role: String? = nil) {
        self.id = id
        self.name = name
        self.avatarUrl = avatarUrl
        self.isOwner = isOwner
        self.role = role
        encryption = nil
    }

    static let preview = Team(id: "64b5f1c2e4b0a1d2c3e4f5a6", name: "Zeabur", isOwner: true)
}

/// `GET /invitations` row: an invitation to this account's email, answered or not.
struct TeamInvitation: Decodable, Identifiable, Equatable, Sendable {
    struct Summary: Decodable, Equatable, Sendable {
        let name: String
        let avatarUrl: String?
    }

    let id: String
    let teamId: String
    /// Absent when the team has since been deleted.
    let team: Summary?
    let role: String?
    /// When the invitation was sent, as the backend wrote it.
    let invitedAt: String?
    let acceptedAt: String?
    let rejectedAt: String?

    var isPending: Bool { acceptedAt == nil && rejectedAt == nil }
    var teamName: String { team?.name ?? "" }
    var invitedDate: Date? {
        guard let invitedAt else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: invitedAt) ?? ISO8601DateFormatter().date(from: invitedAt)
    }
    /// What the team picker shows, so the list reads like the one beside it.
    var asTeam: Team { Team(id: teamId, name: teamName, avatarUrl: team?.avatarUrl) }
}
