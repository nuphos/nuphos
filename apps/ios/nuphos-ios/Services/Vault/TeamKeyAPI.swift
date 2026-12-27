import CryptoKit
import Foundation

/// `/teams/:teamId/vault/team-key`: names, device public keys and wrapped keys only, never a readable team key.
enum TeamKeyAPI {
    struct Recipient: Decodable, Identifiable, Equatable {
        enum State: String, Decodable { case pending, approved }
        let id: String
        let userId: String
        let deviceId: String
        let name: String
        let publicKey: String
        let state: State
        let computer: Bool?

        var fingerprint: String { VaultFormat.fingerprint(Data(base64Encoded: publicKey) ?? Data()) }
    }

    /// `wraps` holds only the ones for the caller's own approved recipients.
    struct Version: Decodable, Equatable {
        struct Wrap: Decodable, Equatable { let recipientId: String; let wrapped: String }
        let version: Int
        let wraps: [Wrap]
    }

    struct Status: Decodable, Equatable {
        let recipients: [Recipient]
        let versions: [Version]
        let rotationRequired: Bool?

        /// Every version of the key, opened with this device's Vault key.
        func open(teamId: String, deviceId: String, with privateKey: Curve25519.KeyAgreement.PrivateKey) throws -> [Int: Data] {
            try TeamKey.open(
                teamId: teamId, deviceId: deviceId,
                recipients: recipients.map { .init(id: $0.id, deviceId: $0.deviceId, approved: $0.state == .approved) },
                versions: versions.map { version in
                    .init(version: version.version, wraps: Dictionary(version.wraps.map { ($0.recipientId, $0.wrapped) }) { first, _ in first })
                },
                with: privateKey
            )
        }
    }

    private static func path(_ teamId: String) -> String { "teams/\(teamId)/vault/team-key" }

    static func status(token: String, teamId: String) async throws -> Status {
        try await ConnectorsAPI.send("GET", path(teamId), token: token, body: ConnectorsAPI.Empty?.none)
    }

    static func request(token: String, teamId: String, deviceId: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "POST", "\(path(teamId))/recipients", token: token, body: ["deviceId": deviceId]
        )
    }

    /// `wraps` is every version of the key, by number, wrapped for that recipient.
    static func approve(token: String, teamId: String, recipientId: String, wraps: [Int: String]) async throws {
        struct Wrap: Encodable { let version: Int; let wrapped: String }
        struct Body: Encodable { let wraps: [Wrap] }
        try await ConnectorsAPI.sendIgnoringResponse(
            "POST", "\(path(teamId))/recipients/\(recipientId)/approve", token: token,
            body: Body(wraps: wraps.sorted { $0.key < $1.key }.map { Wrap(version: $0.key, wrapped: $0.value) })
        )
    }

    /// Declines or cancels a request.
    static func remove(token: String, teamId: String, recipientId: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "DELETE", "\(path(teamId))/recipients/\(recipientId)", token: token, body: ConnectorsAPI.Empty?.none
        )
    }
}
