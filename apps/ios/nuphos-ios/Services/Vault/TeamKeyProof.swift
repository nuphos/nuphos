import CryptoKit
import Foundation

/// What the team key itself vouches for (nuphos/nuphos#7143), as Desktop (`apps/desktop/electron/vault/team-proof.ts`),
/// the CLI and Android work it out: which versions belong together, which devices hold the newest one, and that an
/// approval came from a device that holds it. Each value is an HMAC under a key derived from the newest version.
nonisolated enum TeamKeyProof {
    /// The newest version a device accepted, and the hash of its key.
    struct Accepted: Codable, Equatable { let version: Int; let hash: String }
    /// The answer to a device's code, under the version it was approved at.
    struct Confirm: Decodable, Equatable { let version: Int; let proof: String }

    /// Ties every earlier version to the newest.
    static func link(_ keys: [Int: Data], teamId: String) throws -> String {
        let all = try ordered(keys)
        return mac(all, teamId, "link", all.dropLast().reduce(Data(), +))
    }

    /// Says the device with `publicKey` holds the newest version.
    static func holder(_ keys: [Int: Data], teamId: String, publicKey: Data) throws -> String {
        mac(try ordered(keys), teamId, "holder", publicKey)
    }

    /// Answers a new device's code: `secret` is the part of it that only the device showed.
    static func confirm(_ keys: [Int: Data], teamId: String, publicKey: Data, secret: Data) throws -> String {
        mac(try ordered(keys), teamId, "confirm", publicKey + secret)
    }

    /// What a device keeps once it accepted `keys`.
    static func accepted(_ keys: [Int: Data]) throws -> Accepted {
        let all = try ordered(keys)
        return Accepted(version: all.count, hash: hash(all[all.count - 1]))
    }

    /// Whether `keys` continue from what this device accepted before, and belong together.
    static func continues(_ keys: [Int: Data], teamId: String, link: String, from was: Accepted) throws -> Bool {
        guard let known = keys[was.version], same(hash(known), was.hash) else { return false }
        return same(try self.link(keys, teamId: teamId), link)
    }

    /// Whether `confirm`, made at its version, answers the code this device showed with `secret`.
    static func confirms(
        _ keys: [Int: Data], teamId: String, link: String, publicKey: Data, secret: Data, confirm: Confirm
    ) throws -> Bool {
        guard keys[confirm.version] != nil else { return false }
        let then = keys.filter { $0.key <= confirm.version }
        return try same(self.confirm(then, teamId: teamId, publicKey: publicKey, secret: secret), confirm.proof)
            && same(self.link(keys, teamId: teamId), link)
    }

    /// Every version from the first, oldest first.
    private static func ordered(_ keys: [Int: Data]) throws -> [Data] {
        let all = (0..<keys.count).compactMap { keys[$0 + 1] }.filter { $0.count == 32 }
        guard !all.isEmpty, all.count == keys.count else { throw TeamKey.NotHeld() }
        return all
    }

    private static func mac(_ keys: [Data], _ teamId: String, _ label: String, _ data: Data) -> String {
        let derived = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: keys[keys.count - 1]), salt: Data(teamId.utf8),
            info: Data("nuphos-team-key/v1 \(label)".utf8), outputByteCount: 32
        )
        let version = withUnsafeBytes(of: UInt32(keys.count).bigEndian) { Data($0) }
        return Data(HMAC<SHA256>.authenticationCode(for: version + data, using: derived)).base64EncodedString()
    }

    private static func hash(_ key: Data) -> String { Data(SHA256.hash(data: key)).base64EncodedString() }

    /// Digests compare in constant time, strings do not.
    private static func same(_ one: String, _ other: String) -> Bool {
        SHA256.hash(data: Data(one.utf8)) == SHA256.hash(data: Data(other.utf8))
    }
}
