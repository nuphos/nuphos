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

    // MARK: - The code a waiting device shows, in Crockford base32

    private static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    private static let printBytes = 10
    /// The bytes of a device's code that only the device knows.
    static let secretBytes = 5

    /// The key's fingerprint, then the secret, in groups of four.
    static func code(publicKey: Data, secret: Data) -> String {
        let bits = (fingerprint(publicKey) + secret).flatMap { byte in (0..<8).map { byte >> (7 - $0) & 1 } }
        let letters = stride(from: 0, to: bits.count, by: 5).map { alphabet[Int(bits[$0..<$0 + 5].reduce(0) { $0 << 1 | $1 })] }
        return stride(from: 0, to: letters.count, by: 4).map { String(letters[$0..<$0 + 4]) }.joined(separator: "-")
    }

    /// The bytes of a typed code, forgiving case, spaces, dashes and the usual look-alikes; nil when it is not one.
    static func codeBytes(_ typed: String) -> Data? {
        let alike: [Character: Character] = ["O": "0", "I": "1", "L": "1"]
        let values = typed.uppercased().filter { !$0.isWhitespace && $0 != "-" }.map { alphabet.firstIndex(of: alike[$0] ?? $0) }
        guard values.count == (printBytes + secretBytes) * 8 / 5, !values.contains(nil) else { return nil }
        let bits = values.compactMap(\.self).flatMap { value in (0..<5).map { UInt8(value >> (4 - $0) & 1) } }
        return Data(stride(from: 0, to: bits.count, by: 8).map { bits[$0..<$0 + 8].reduce(0) { $0 << 1 | $1 } })
    }

    /// The secret in the bytes of a code, or nil when it is the code of another key.
    static func secret(in code: Data, for publicKey: Data) -> Data? {
        code.prefix(printBytes) == fingerprint(publicKey) ? Data(code.suffix(secretBytes)) : nil
    }

    private static func fingerprint(_ publicKey: Data) -> Data { Data(SHA256.hash(data: publicKey).prefix(printBytes)) }
}
