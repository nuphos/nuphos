import CryptoKit
import Foundation
import Observation
import UIKit

/// The Vault screen's state: this person's devices and item names, and what this phone does with
/// them. Plaintext never lands here; a value is returned to the one view that asked and is not
/// logged, cached or sent to analytics.
@MainActor
@Observable
final class VaultStore {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    enum Phase: Equatable {
        case loading, loaded, failed(String)
    }

    private(set) var devices: [VaultAPI.Device] = []
    private(set) var items: [VaultAPI.Summary] = []
    private(set) var phase = Phase.loading
    /// This phone's key, when the vault still knows it.
    private(set) var mine: VaultDeviceKey.Meta?

    private let token: String
    private let userId: String
    private let loadMeta: (String) -> VaultDeviceKey.Meta?

    /// `loadMeta` is where this phone's key is looked up; tests that have no Keychain pass their own.
    init(token: String, userId: String, loadMeta: @escaping (String) -> VaultDeviceKey.Meta? = VaultDeviceKey.meta(for:)) {
        self.token = token
        self.userId = userId
        self.loadMeta = loadMeta
    }

    var thisDevice: VaultAPI.Device? { devices.first { $0.id == mine?.deviceId } }
    var canOpenItems: Bool { thisDevice?.state == .enrolled }

    /// This phone's print comes from the key it holds, never from what the backend returned.
    func fingerprint(of device: VaultAPI.Device) -> String {
        let key = device.id == mine?.deviceId ? mine?.publicKey : Data(base64Encoded: device.publicKey)
        return VaultFormat.fingerprint(key ?? Data())
    }

    func deviceNames(_ ids: [String]) -> String {
        ids.map { id in devices.first { $0.id == id }?.name ?? String(localized: "Removed device") }.joined(separator: ", ")
    }

    func load() async {
        do {
            async let remote = VaultAPI.devices(token: token)
            async let names = VaultAPI.items(token: token)
            (devices, items) = try await (remote, names)
            mine = loadMeta(userId)
            // Removed from the vault elsewhere: the key is of no use, start over with a new one.
            if let mine, !devices.contains(where: { $0.id == mine.deviceId }) {
                VaultDeviceKey.delete(for: userId)
                self.mine = nil
            }
            phase = .loaded
        } catch {
            // A cancelled request throws URLError(.cancelled), not CancellationError (#3620).
            guard !Task.isCancelled else { return }
            phase = .failed(error.localizedDescription)
        }
    }

    /// Adds this phone. The first device is trusted on first use; a later one waits for approval.
    func enroll() async throws {
        let key = Curve25519.KeyAgreement.PrivateKey()
        let device = try await VaultAPI.addDevice(
            token: token, name: String("\(UIDevice.current.name) (iOS)".prefix(64)), publicKey: key.publicKey.rawRepresentation
        )
        do {
            try VaultDeviceKey.save(key, deviceId: device.id, for: userId)
        } catch {
            // A device whose key was never kept could approve nobody: take it back out.
            try? await VaultAPI.removeDevice(token: token, deviceId: device.id)
            throw error
        }
        await load()
    }

    /// Only the key whose fingerprint the person compared: one swapped in since then is refused.
    func approve(_ device: VaultAPI.Device, confirmed: String) async throws {
        let current = try await VaultAPI.devices(token: token).first { $0.id == device.id }
        guard current?.state == .pending else { throw Failure(String(localized: "That device is no longer waiting for approval.")) }
        guard VaultFormat.fingerprint(Data(base64Encoded: current?.publicKey ?? "") ?? Data()) == confirmed else {
            throw Failure(String(localized: "That device’s key changed since you compared it. Nothing was approved."))
        }
        try await VaultAPI.approve(token: token, deviceId: device.id)
        await load()
    }

    /// Items are not re-keyed: a removed device that kept a copy of a key can still open that copy.
    func remove(_ device: VaultAPI.Device) async throws {
        try await VaultAPI.removeDevice(token: token, deviceId: device.id)
        if device.id == mine?.deviceId {
            VaultDeviceKey.delete(for: userId)
            mine = nil
        }
        await load()
    }

    func delete(_ name: String) async throws {
        try await VaultAPI.deleteItem(token: token, name: try checked(name))
        await load()
    }

    /// Why this phone cannot open an item, as the list stands; nil when it can.
    func refusal(_ name: String) -> String? {
        guard canOpenItems, let mine else { return String(localized: "Approve this device from a device already in your Vault first.") }
        guard let item = items.first(where: { $0.name == name }), !item.deviceIds.contains(mine.deviceId) else { return nil }
        return String(localized: "This item is not shared with this device.")
    }

    /// An item's value and the `updatedAt` it was read at.
    func read(_ name: String) async throws -> (value: String, seen: String) {
        guard canOpenItems, let mine else { throw Failure(String(localized: "Approve this device from a device already in your Vault first.")) }
        let item = try await VaultAPI.item(token: token, name: try checked(name))
        guard let wrapped = item.keys.first(where: { $0.deviceId == mine.deviceId }) else {
            throw Failure(String(localized: "This item is not shared with this device."))
        }
        let userId = userId
        let privateKey = try await Task.detached {
            try VaultDeviceKey.load(for: userId, reason: String(localized: "Unlock your Vault to read this item."))
        }.value
        let itemKey = try VaultFormat.unwrap(wrapped.wrapped, name: name, with: privateKey)
        return (String(decoding: try VaultFormat.open(item.ciphertext, name: name, with: itemKey), as: UTF8.self), item.updatedAt)
    }

    /// Saves under a new item key. An edit passes the devices the item is already shared with and
    /// keeps them; a new item (`sharedWith` nil) goes to every enrolled device that is not a computer
    /// (#5088). `seen` is nil for a new item.
    func save(_ name: String, value: String, sharedWith: [String]?, seen: String?) async throws {
        try checked(name)
        guard canOpenItems else { throw Failure(String(localized: "Approve this device from a device already in your Vault first.")) }
        let plain = Data(value.utf8)
        guard plain.count <= VaultFormat.maxValue else {
            throw Failure(String(localized: "A Vault item holds at most 64 KiB."))
        }
        let itemKey = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let devices = try await VaultAPI.devices(token: token)
        // Without the field a computer cannot be told from a phone: share with no one rather than guess.
        guard sharedWith != nil || devices.contains(where: { $0.computer != nil }) else {
            throw Failure(String(localized: "This Nuphos server is too old to share new Vault items from iPhone. Try again after it updates."))
        }
        let keys = try devices.filter {
            $0.state == .enrolled && (sharedWith?.contains($0.id) ?? ($0.computer != true))
        }.map {
            VaultAPI.Key(deviceId: $0.id, wrapped: try VaultFormat.wrap(itemKey, name: name, to: Data(base64Encoded: $0.publicKey) ?? Data()))
        }
        try await VaultAPI.put(token: token, name: name, ciphertext: VaultFormat.seal(plain, name: name, with: itemKey), keys: keys, seen: seen)
        await load()
    }

    @discardableResult
    func checked(_ name: String) throws -> String {
        guard VaultFormat.validName(name) else {
            throw Failure(String(localized: "A name is up to 128 letters, digits, “.”, “_” or “-”, starting with a letter or digit."))
        }
        return name
    }
}
