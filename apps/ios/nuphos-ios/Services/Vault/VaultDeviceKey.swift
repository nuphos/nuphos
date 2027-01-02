import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// This phone's Vault key. The private half sits in the Keychain on this device only, outside
/// backups, and every read asks for Face ID, Touch ID or the passcode. What the lists need without
/// asking (the device id and the public key, so its fingerprint) is kept apart from it.
nonisolated enum VaultDeviceKey {
    struct Meta: Codable, Equatable {
        let deviceId: String
        let publicKey: Data
        /// The public key of every other device whose fingerprint was compared on this phone, by device id.
        var trusted: [String: String]?
    }

    enum Failure: LocalizedError {
        case cancelled, noPasscode, unhandled(OSStatus)

        var errorDescription: String? {
            switch self {
            case .cancelled: nil
            case .noPasscode: String(localized: "Set a passcode on this iPhone to keep Vault keys on it.")
            case .unhandled: String(localized: "The Vault key could not be used.")
            }
        }

        init(_ status: OSStatus) {
            switch status {
            case errSecUserCanceled: self = .cancelled
            case errSecNotAvailable, errSecParam: self = .noPasscode
            default: self = .unhandled(status)
            }
        }
    }

    private static let service = "ai.nuphos.ios.vault"

    private static func metaKey(_ userId: String) -> String { "vault-device-\(userId)" }
    /// Where `TeamKeyMemory` keeps what goes with this key.
    static func teamsKey(_ userId: String) -> String { "vault-teams-\(userId)" }

    private static func query(_ userId: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: userId,
        ]
    }

    static func meta(for userId: String) -> Meta? {
        Keychain.read(metaKey(userId)).flatMap { try? JSONDecoder().decode(Meta.self, from: Data($0.utf8)) }
    }

    static func save(_ key: Curve25519.KeyAgreement.PrivateKey, deviceId: String, for userId: String) throws {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, &error
        ) else { throw error!.takeRetainedValue() }
        delete(for: userId)
        let add = SecItemAdd(query(userId).merging([
            kSecValueData as String: key.rawRepresentation,
            kSecAttrAccessControl as String: access,
        ]) { $1 } as CFDictionary, nil)
        guard add == errSecSuccess else { throw Failure(add) }
        try save(Meta(deviceId: deviceId, publicKey: key.publicKey.rawRepresentation), for: userId)
    }

    static func save(_ meta: Meta, for userId: String) throws {
        try Keychain.write(String(decoding: JSONEncoder().encode(meta), as: UTF8.self), for: metaKey(userId))
    }

    /// Asks the person to unlock with `reason`; blocks until they answer, so call it off the main actor.
    static func load(for userId: String, reason: String) throws -> Curve25519.KeyAgreement.PrivateKey {
        let context = LAContext()
        context.localizedReason = reason
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query(userId).merging([
            kSecReturnData as String: true,
            kSecUseAuthenticationContext as String: context,
        ]) { $1 } as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { throw Failure(status) }
        return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data)
    }

    static func delete(for userId: String) {
        SecItemDelete(query(userId) as CFDictionary)
        Keychain.delete(metaKey(userId))
        Keychain.delete(teamsKey(userId))
    }
}
