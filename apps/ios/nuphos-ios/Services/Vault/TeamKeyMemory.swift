import Foundation
import Security

/// What this device remembers of its teams' keys, kept as long as its Vault key (nuphos/nuphos#7143). Read without
/// asking the person: it holds no key.
@MainActor
struct TeamKeyMemory {
    struct Team: Codable, Equatable {
        /// The version this device accepted last.
        var accepted: TeamKeyProof.Accepted?
        /// While it waits for an approval, the part of the code it shows that only it knows.
        var secret: Data?
        /// The newest version when its keys last did not open or were not taken.
        var refused: Int?
    }

    /// Where the teams are kept; tests that have no Keychain pass their own.
    let read: () throws -> String?
    let write: (String) throws -> Void

    static func device(_ userId: String) -> TeamKeyMemory {
        let key = VaultDeviceKey.teamsKey(userId)
        return TeamKeyMemory(read: { try Keychain.load(key) }, write: { try Keychain.write($0, for: key) })
    }

    private func teams() throws -> [String: Team] {
        try read().flatMap { try? JSONDecoder().decode([String: Team].self, from: Data($0.utf8)) } ?? [:]
    }

    func team(_ teamId: String) throws -> Team { try teams()[teamId] ?? Team() }

    private func keep(_ team: Team, for teamId: String) throws {
        var all = try teams()
        guard all[teamId] != team else { return }
        all[teamId] = team
        try write(String(decoding: JSONEncoder().encode(all), as: UTF8.self))
    }

    /// The secret in this device's code, made when it first shows one. Asking anew leaves what it refused behind.
    func secret(_ teamId: String) throws -> Data {
        var team = try team(teamId)
        let secret = try team.secret ?? random()
        team.secret = secret
        team.refused = nil
        try keep(team, for: teamId)
        return secret
    }

    private func random() throws -> Data {
        var bytes = [UInt8](repeating: 0, count: TeamKey.secretBytes)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard status == errSecSuccess else { throw VaultDeviceKey.Failure(status) }
        return Data(bytes)
    }

    /// Remembers that the keys up to `version` did not open here or were not taken.
    func refuse(_ version: Int?, _ teamId: String) throws {
        var team = try team(teamId)
        team.refused = version
        try keep(team, for: teamId)
    }

    /// Takes the keys this device opened, or throws: they continue from what it accepted, or they come with the
    /// answer to its own code. It then remembers them instead.
    func accept(_ keys: [Int: Data], teamId: String, publicKey: Data, link: String?, confirm: TeamKeyProof.Confirm?) throws {
        guard let link else { throw TeamKey.NotHeld() }
        var was = try team(teamId)
        var right = try was.accepted.map { try TeamKeyProof.continues(keys, teamId: teamId, link: link, from: $0) } ?? false
        if !right, let secret = was.secret, let confirm {
            right = try TeamKeyProof.confirms(
                keys, teamId: teamId, link: link, publicKey: publicKey, secret: secret, confirm: confirm
            )
        }
        if right { return try keep(Team(accepted: TeamKeyProof.accepted(keys)), for: teamId) }
        // A code is answered once. Asking again shows a new one.
        if confirm != nil {
            was.secret = nil
            try keep(was, for: teamId)
        }
        throw TeamKey.NotHeld()
    }
}
