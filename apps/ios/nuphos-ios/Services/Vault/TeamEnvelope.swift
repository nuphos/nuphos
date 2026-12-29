import CryptoKit
import Foundation

/// The envelope of an end-to-end encrypted team field (nuphos/nuphos#7146), byte for byte Desktop's
/// (`apps/desktop/electron/vault/envelope.ts`) and the CLI's: `e2e1.<keyVersion>.<base64url(salt ‖ nonce ‖ ct ‖ tag)>`,
/// sealed with AES-256-GCM under a key derived per value from the team key with HKDF-SHA256.
nonisolated enum TeamEnvelope {
    struct Invalid: Error {}

    /// Where a value lives, bound as associated data so it opens nowhere else.
    nonisolated struct Place {
        var teamId: String
        var kind: String
        var recordId: String
        var field: String
    }

    private static let kinds: Set = ["message", "event", "memory", "title"]
    private static let saltSize = 16
    /// The team key's own bound on versions (`MAX_TEAM_KEY_VERSIONS` in the backend).
    private static let maxVersion = 1000

    /// Encryption adds this many bytes before base64.
    static let overhead = saltSize + 12 + 16

    private static func associated(_ at: Place) throws -> Data {
        let parts = [at.teamId, at.kind, at.recordId, at.field]
        guard kinds.contains(at.kind), !parts.contains(where: { $0.isEmpty || $0.contains("|") }) else { throw Invalid() }
        return Data((["nuphos-e2e/v1"] + parts).joined(separator: "|").utf8)
    }

    private static func recordKey(_ teamKey: Data, salt: Data, kind: String) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: teamKey), salt: salt,
            info: Data("nuphos-e2e/v1 \(kind)".utf8), outputByteCount: 32
        )
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Whether a stored value is an envelope; anything else is legacy plaintext.
    static func isEnvelope(_ value: String) -> Bool {
        value.prefixMatch(of: #/e2e[0-9]+\./#) != nil
    }

    /// `salt` and `nonce` are for tests.
    static func seal(
        _ plain: String, version: Int, at: Place, with teamKey: Data,
        salt: Data = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }, nonce: AES.GCM.Nonce = AES.GCM.Nonce()
    ) throws -> String {
        guard (1...maxVersion).contains(version) else { throw Invalid() }
        let box = try AES.GCM.seal(
            Data(plain.utf8), using: recordKey(teamKey, salt: salt, kind: at.kind), nonce: nonce,
            authenticating: associated(at)
        )
        guard let combined = box.combined else { throw Invalid() }
        return "e2e1.\(version).\(base64url(salt + combined))"
    }

    /// The team key version a value was sealed under, to find the key before opening it.
    static func keyVersion(_ value: String) throws -> Int {
        guard let match = value.wholeMatch(of: #/e2e1\.([1-9][0-9]{0,3})\.[A-Za-z0-9_-]+/#),
              let version = Int(match.1), version <= maxVersion else { throw Invalid() }
        return version
    }

    /// Opens a value with the team key of its version; a legacy value comes back as it is.
    static func open(_ value: String, at: Place, with teamKey: (Int) throws -> Data) throws -> String {
        guard isEnvelope(value) else { return value }
        let version = try keyVersion(value)
        let encoded = String(value[value.index(after: value.lastIndex(of: ".")!)...])
        var standard = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        standard += String(repeating: "=", count: (4 - standard.count % 4) % 4)
        // Refuse stray trailing bits as Desktop and the CLI do, so all read the same values.
        guard let body = Data(base64Encoded: standard), base64url(body) == encoded, body.count >= overhead else {
            throw Invalid()
        }
        let opened = try AES.GCM.open(
            AES.GCM.SealedBox(combined: Data(body.dropFirst(saltSize))),
            using: recordKey(teamKey(version), salt: Data(body.prefix(saltSize)), kind: at.kind),
            authenticating: associated(at)
        )
        return String(decoding: opened, as: UTF8.self)
    }
}
