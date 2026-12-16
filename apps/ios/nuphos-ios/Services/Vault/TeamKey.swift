import CryptoKit
import Foundation

/// The team key of an end-to-end encrypted team (nuphos/nuphos#7145), as Desktop
/// (`apps/desktop/electron/vault/team-key.ts`) and the CLI hold it: each version is wrapped per
/// recipient with the Vault item-key wrap, bound to the team and version instead of an item name.
/// `VaultFormat.validName` refuses `|`, so a team key and an item key never open as each other.
nonisolated enum TeamKey {
    struct NotHeld: Error {}

    /// A recipient of `GET /teams/:teamId/vault/team-key`.
    nonisolated struct Recipient {
        var id: String
        var deviceId: String
        var approved: Bool
    }

    /// One version, with the wraps for the caller's own recipients: recipient id to wrapped key.
    nonisolated struct Version {
        var version: Int
        var wraps: [String: String]
    }

    static func bound(_ teamId: String, _ version: Int) -> String {
        "nuphos-team-key/v1|\(teamId)|\(version)"
    }

    static func wrap(_ key: Data, teamId: String, version: Int, to publicKey: Data) throws -> String {
        try VaultFormat.wrap(key, name: bound(teamId, version), to: publicKey)
    }

    static func unwrap(
        _ wrapped: String, teamId: String, version: Int, with privateKey: Curve25519.KeyAgreement.PrivateKey
    ) throws -> Data {
        try VaultFormat.unwrap(wrapped, name: bound(teamId, version), with: privateKey)
    }

    /// Every version, by number, opened with the key of this device once its recipient is approved.
    static func open(
        teamId: String, deviceId: String, recipients: [Recipient], versions: [Version],
        with privateKey: Curve25519.KeyAgreement.PrivateKey
    ) throws -> [Int: Data] {
        guard let mine = recipients.first(where: { $0.deviceId == deviceId && $0.approved }) else { throw NotHeld() }
        var keys: [Int: Data] = [:]
        for v in versions {
            guard let wrapped = v.wraps[mine.id] else { throw NotHeld() }
            keys[v.version] = try unwrap(wrapped, teamId: teamId, version: v.version, with: privateKey)
        }
        return keys
    }
}
