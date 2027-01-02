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
    private let saveMeta: (VaultDeviceKey.Meta, String) throws -> Void

    /// `loadMeta` and `saveMeta` are where this phone's key is kept; tests that have no Keychain pass their own.
    init(
        token: String, userId: String,
        loadMeta: @escaping (String) -> VaultDeviceKey.Meta? = VaultDeviceKey.meta(for:),
        saveMeta: @escaping (VaultDeviceKey.Meta, String) throws -> Void = { try VaultDeviceKey.save($0, for: $1) }
    ) {
        self.token = token
        self.userId = userId
        self.loadMeta = loadMeta
        self.saveMeta = saveMeta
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

    /// The devices a new item would go to if they were approved on this phone, as the editor names them.
    var leftOut: [VaultAPI.Device] { Self.leftOut(devices) }

    private static func leftOut(_ compared: [VaultAPI.Device]) -> [VaultAPI.Device] {
        compared.filter { $0.state == .pending && $0.computer != true }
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
            // A phone still waiting can confirm no one: it lists the others as the backend does.
            if canOpenItems { devices = compared(devices) }
            // A device that left the vault has to be compared again if it comes back.
            for id in (mine?.trusted ?? [:]).keys where !devices.contains(where: { $0.id == id }) { try trust(id, nil) }
            phase = .loaded
        } catch {
            // A cancelled request throws URLError(.cancelled), not CancellationError (#3620).
            guard !Task.isCancelled else { return }
            phase = .failed(error.localizedDescription)
        }
    }

    /// The devices with this phone under the key it holds, and one whose key was not compared here as waiting.
    private func compared(_ devices: [VaultAPI.Device]) -> [VaultAPI.Device] {
        devices.map { device in
            var device = device
            if let mine, device.id == mine.deviceId {
                device.publicKey = mine.publicKey.base64EncodedString()
            } else if mine?.trusted?[device.id] != device.publicKey {
                device.state = .pending
            }
            return device
        }
    }

    /// Keeps the key compared for a device; nil forgets the device.
    private func trust(_ deviceId: String, _ publicKey: String?) throws {
        guard var meta = mine else { return }
        meta.trusted = (meta.trusted ?? [:]).merging([deviceId: publicKey ?? ""]) { $1 }.filter { !$0.value.isEmpty }
        try saveMeta(meta, userId)
        mine = meta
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
        guard let current = try await VaultAPI.devices(token: token).first(where: { $0.id == device.id }) else {
            throw Failure(String(localized: "That device is no longer waiting for approval."))
        }
        guard VaultFormat.fingerprint(Data(base64Encoded: current.publicKey) ?? Data()) == confirmed else {
            throw Failure(String(localized: "That device’s key changed since you compared it. Nothing was approved."))
        }
        if current.state == .pending { try await VaultAPI.approve(token: token, deviceId: device.id) }
        try trust(device.id, current.publicKey)
        await load()
    }

    /// Items are not re-keyed: a removed device that kept a copy of a key can still open that copy.
    func remove(_ device: VaultAPI.Device) async throws {
        try await VaultAPI.removeDevice(token: token, deviceId: device.id)
        if device.id == mine?.deviceId {
            VaultDeviceKey.delete(for: userId)
            mine = nil
        } else {
            try trust(device.id, nil)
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
    /// (#5088). Each gets it under the key compared on this phone. `seen` is nil for a new item.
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
        let listed = compared(devices)
        // Only devices the editor named may be left out: show the list as it is now, and let the person save again.
        if sharedWith == nil, !Set(Self.leftOut(listed).map(\.id)).isSubset(of: leftOut.map(\.id)) {
            await load()
            throw Failure(String(localized: "Your devices changed. Check who this item is shared with, then save again."))
        }
        let compared = listed.filter { $0.state == .enrolled }
        // An edit never leaves out a device that has the item without saying so.
        if let left = devices.first(where: { device in
            device.state == .enrolled && sharedWith?.contains(device.id) == true && !compared.contains { $0.id == device.id }
        }) {
            throw Failure(String(localized: "\(left.name) isn’t confirmed on this device yet. Approve it under Devices, then save again."))
        }
        let keys = try compared.filter {
            sharedWith?.contains($0.id) ?? ($0.computer != true)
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
