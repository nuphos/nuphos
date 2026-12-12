import Foundation

/// `/vault/*` on api.nuphos.ai: ciphertext, wrapped item keys and device public keys only. It
/// rides the connectors transport, so a step-up prompt and error messages behave the same.
enum VaultAPI {
    struct Device: Decodable, Identifiable, Equatable {
        enum State: String, Decodable { case pending, enrolled }
        let id: String
        let name: String
        let publicKey: String
        let state: State
        /// A computer a Bot or agent runs on holds this key. Older backends do not say.
        let computer: Bool?
    }

    struct Key: Codable, Equatable {
        let deviceId: String
        let wrapped: String
    }

    struct Summary: Decodable, Identifiable, Equatable {
        var id: String { name }
        let name: String
        let updatedAt: String
        /// The devices it is shared with: the only ones holding its key.
        let deviceIds: [String]
    }

    struct Item: Decodable {
        let ciphertext: String
        let keys: [Key]
        let updatedAt: String
    }

    static func devices(token: String) async throws -> [Device] {
        struct Reply: Decodable { let devices: [Device] }
        let reply: Reply = try await ConnectorsAPI.send("GET", "vault/devices", token: token, body: ConnectorsAPI.Empty?.none)
        return reply.devices
    }

    static func addDevice(token: String, name: String, publicKey: Data) async throws -> Device {
        struct Body: Encodable { let name: String; let publicKey: String }
        struct Reply: Decodable { let device: Device }
        let reply: Reply = try await ConnectorsAPI.send(
            "POST", "vault/devices", token: token, body: Body(name: name, publicKey: publicKey.base64EncodedString())
        )
        return reply.device
    }

    static func approve(token: String, deviceId: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "POST", "vault/devices/\(deviceId)/approve", token: token, body: ConnectorsAPI.Empty?.none
        )
    }

    static func removeDevice(token: String, deviceId: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "DELETE", "vault/devices/\(deviceId)", token: token, body: ConnectorsAPI.Empty?.none
        )
    }

    static func items(token: String) async throws -> [Summary] {
        struct Reply: Decodable { let items: [Summary] }
        let reply: Reply = try await ConnectorsAPI.send("GET", "vault/items", token: token, body: ConnectorsAPI.Empty?.none)
        return reply.items
    }

    static func item(token: String, name: String) async throws -> Item {
        struct Reply: Decodable { let item: Item }
        let reply: Reply = try await ConnectorsAPI.send("GET", "vault/items/\(name)", token: token, body: ConnectorsAPI.Empty?.none)
        return reply.item
    }

    /// `seen` is the item's `updatedAt` as last read, nil for a new one: a changed item is refused.
    static func put(token: String, name: String, ciphertext: String, keys: [Key], seen: String?) async throws {
        struct Body: Encodable {
            let ciphertext: String
            let keys: [Key]
            let updatedAt: String?
            // The backend wants an explicit null for a new item.
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(ciphertext, forKey: .ciphertext)
                try container.encode(keys, forKey: .keys)
                try container.encode(updatedAt, forKey: .updatedAt)
            }
            enum CodingKeys: String, CodingKey { case ciphertext, keys, updatedAt }
        }
        try await ConnectorsAPI.sendIgnoringResponse(
            "PUT", "vault/items/\(name)", token: token, body: Body(ciphertext: ciphertext, keys: keys, updatedAt: seen)
        )
    }

    static func deleteItem(token: String, name: String) async throws {
        try await ConnectorsAPI.sendIgnoringResponse(
            "DELETE", "vault/items/\(name)", token: token, body: ConnectorsAPI.Empty?.none
        )
    }
}
