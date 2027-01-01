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
        /// The answer to the code this device showed.
        let confirm: TeamKeyProof.Confirm?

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
        /// What ties the versions together; nil while the newest has none.
        let link: String?

        var newest: Int? { versions.map(\.version).max() }

        /// Every version of the key, opened with this device's Vault key and checked against what it remembers,
        /// which also learns when that fails.
        func open(
            teamId: String, deviceId: String, with privateKey: Curve25519.KeyAgreement.PrivateKey, memory: TeamKeyMemory
        ) throws -> [Int: Data] {
            do {
                return try opened(teamId: teamId, deviceId: deviceId, with: privateKey, memory: memory)
            } catch {
                try? memory.refuse(newest, teamId)
                throw error
            }
        }

        private func opened(
            teamId: String, deviceId: String, with privateKey: Curve25519.KeyAgreement.PrivateKey, memory: TeamKeyMemory
        ) throws -> [Int: Data] {
            let keys = try TeamKey.open(
                teamId: teamId, deviceId: deviceId,
                recipients: recipients.map { .init(id: $0.id, deviceId: $0.deviceId, approved: $0.state == .approved) },
                versions: versions.map { version in
                    .init(version: version.version, wraps: Dictionary(version.wraps.map { ($0.recipientId, $0.wrapped) }) { first, _ in first })
                },
                with: privateKey
            )
            try memory.accept(
                keys, teamId: teamId, publicKey: privateKey.publicKey.rawRepresentation, link: link,
                confirm: recipients.first { $0.deviceId == deviceId }?.confirm
            )
            return keys
        }
    }

    private static func path(_ teamId: String) -> String { "teams/\(teamId)/vault/team-key" }

    static func status(token: String, teamId: String) async throws -> Status {
        struct Reply: Decodable {
            enum Key: CodingKey { case link }
            let status: Status
            let tellsLink: Bool
            init(from decoder: any Decoder) throws {
                status = try Status(from: decoder)
                tellsLink = try decoder.container(keyedBy: Key.self).contains(.link)
            }
        }
        let reply: Reply = try await ConnectorsAPI.send("GET", path(teamId), token: token, body: ConnectorsAPI.Empty?.none)
        guard reply.tellsLink else {
            throw VaultStore.Failure(String(localized: "Update the Nuphos server to use the team key on this device."))
        }
        return reply.status
    }

    static func request(token: String, teamId: String, deviceId: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "POST", "\(path(teamId))/recipients", token: token, body: ["deviceId": deviceId]
        )
    }

    /// What lets a recipient check its copies, and every holder that it got them.
    struct Proofs: Encodable { let holder: String; let confirm: String }

    /// `wraps` is every version of the key, by number, wrapped for that recipient.
    static func approve(token: String, teamId: String, recipientId: String, wraps: [Int: String], proofs: Proofs) async throws {
        struct Wrap: Encodable { let version: Int; let wrapped: String }
        struct Body: Encodable { let wraps: [Wrap]; let proofs: Proofs }
        try await ConnectorsAPI.sendIgnoringResponse(
            "POST", "\(path(teamId))/recipients/\(recipientId)/approve", token: token,
            body: Body(wraps: wraps.sorted { $0.key < $1.key }.map { Wrap(version: $0.key, wrapped: $0.value) }, proofs: proofs)
        )
    }

    /// Declines or cancels a request.
    static func remove(token: String, teamId: String, recipientId: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "DELETE", "\(path(teamId))/recipients/\(recipientId)", token: token, body: ConnectorsAPI.Empty?.none
        )
    }
}
