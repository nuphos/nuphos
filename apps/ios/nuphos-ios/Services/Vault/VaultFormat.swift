import CryptoKit
import Foundation

/// Every Vault format constant, and the code that wraps, unwraps, seals and opens with it, in one
/// place so a later format change (nuphos/nuphos#5787) is an edit here. Byte for byte Desktop's
/// (`apps/desktop/electron/vault/crypto.ts`) and the CLI's: item keys are wrapped per device with
/// HPKE base mode (DHKEM X25519, HKDF-SHA256, AES-256-GCM); values are sealed with AES-256-GCM.
nonisolated enum VaultFormat {
    struct Invalid: Error {}

    static let maxValue = 64 * 1024

    private static let suite = HPKE.Ciphersuite(kem: .Curve25519_HKDF_SHA256, kdf: .HKDF_SHA256, aead: .AES_GCM_256)
    private static let wrapInfo = Data("nuphos-vault/v1 item-key".utf8)
    private static let itemAAD = "nuphos-vault/v1 item:"

    /// The backend's rule, checked here so a name never changes the URL path.
    static func validName(_ name: String) -> Bool {
        name.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9._-]{0,127}/) != nil
    }

    /// What a person compares on both screens before approving a device.
    static func fingerprint(_ publicKey: Data) -> String {
        let hex = SHA256.hash(data: publicKey).map { String(format: "%02X", $0) }.joined()
        return stride(from: 0, to: 20, by: 4).map { at in
            String(hex.dropFirst(at).prefix(4))
        }.joined(separator: "-")
    }

    /// Wraps an item key for one device; the item name is bound as associated data.
    static func wrap(_ itemKey: Data, name: String, to publicKey: Data) throws -> String {
        var sender = try HPKE.Sender(
            recipientKey: Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey),
            ciphersuite: suite, info: wrapInfo
        )
        let sealed = try sender.seal(itemKey, authenticating: Data(name.utf8))
        return (sender.encapsulatedKey + sealed).base64EncodedString()
    }

    static func unwrap(_ wrapped: String, name: String, with privateKey: Curve25519.KeyAgreement.PrivateKey) throws -> Data {
        guard let bytes = Data(base64Encoded: wrapped), bytes.count > 32 else { throw Invalid() }
        var recipient = try HPKE.Recipient(
            privateKey: privateKey, ciphersuite: suite, info: wrapInfo,
            encapsulatedKey: bytes.prefix(32)
        )
        return try recipient.open(bytes.dropFirst(32), authenticating: Data(name.utf8))
    }

    static func seal(_ value: Data, name: String, with itemKey: Data) throws -> String {
        let box = try AES.GCM.seal(value, using: SymmetricKey(data: itemKey), authenticating: Data((itemAAD + name).utf8))
        guard let combined = box.combined else { throw Invalid() }
        return combined.base64EncodedString()
    }

    static func open(_ ciphertext: String, name: String, with itemKey: Data) throws -> Data {
        guard let bytes = Data(base64Encoded: ciphertext) else { throw Invalid() }
        return try AES.GCM.open(
            AES.GCM.SealedBox(combined: bytes), using: SymmetricKey(data: itemKey),
            authenticating: Data((itemAAD + name).utf8)
        )
    }
}
