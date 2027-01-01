import CryptoKit
import Foundation
import Observation

/// A team's key as seen from this device: asking for it, and an administrator approving the devices that
/// asked. An opened key lives only inside `check` and `approve`.
@MainActor
@Observable
final class TeamKeyStore {
    enum Access: Equatable {
        /// The team has no key: an administrator creates it on a computer.
        case noTeamKey
        /// This device is not approved in the person's Vault yet, which asking for the key needs.
        case needsVault
        case canRequest, waiting
        /// No device can take the newest version: an administrator makes the next one on a computer.
        case needsVersion
        /// Approved, but it has not opened and checked its copies yet.
        case unchecked
        case holds
        /// Approved, but without a copy of every version that it can check.
        case incomplete
    }

    private(set) var status: TeamKeyAPI.Status?
    private(set) var members: [String: String] = [:]
    private(set) var loadError: String?
    /// What an administrator types to approve this device, while it waits.
    private(set) var code: String?
    private var remembered = TeamKeyMemory.Team()
    private var enrolled = false
    /// This device's id and the public key it holds.
    private var meta: VaultDeviceKey.Meta?

    private let token: String
    private let teamId: String
    private let userId: String
    private let memory: TeamKeyMemory
    private let loadMeta: (String) -> VaultDeviceKey.Meta?

    /// `memory` and `loadMeta` are what this device keeps; tests that have no Keychain pass their own.
    init(
        token: String, teamId: String, userId: String, memory: TeamKeyMemory? = nil,
        loadMeta: @escaping (String) -> VaultDeviceKey.Meta? = VaultDeviceKey.meta(for:)
    ) {
        self.token = token
        self.teamId = teamId
        self.userId = userId
        self.memory = memory ?? .device(userId)
        self.loadMeta = loadMeta
    }

    var mine: TeamKeyAPI.Recipient? { status?.recipients.first { $0.deviceId == meta?.deviceId } }
    /// This device's comes from the key it holds, not from the list.
    func fingerprint(of recipient: TeamKeyAPI.Recipient) -> String {
        guard let meta, recipient.deviceId == meta.deviceId else { return recipient.fingerprint }
        return VaultFormat.fingerprint(meta.publicKey)
    }
    /// `recovery` is the recovery key's device id, no device to list.
    private var devices: [TeamKeyAPI.Recipient] { status?.recipients.filter { $0.deviceId != "recovery" } ?? [] }
    /// This device's own request is shown apart from the others.
    var requests: [TeamKeyAPI.Recipient] { devices.filter { $0.state == .pending && $0.id != mine?.id } }
    var holders: [TeamKeyAPI.Recipient] { devices.filter { $0.state == .approved } }

    var access: Access {
        guard let status, !status.versions.isEmpty else { return .noTeamKey }
        guard enrolled else { return .needsVault }
        guard let mine else { return .canRequest }
        guard mine.state == .approved else { return .waiting }
        guard status.link != nil else { return .needsVersion }
        guard status.versions.allSatisfy({ $0.wraps.contains { $0.recipientId == mine.id } }) else { return .incomplete }
        if remembered.refused == status.newest { return .incomplete }
        if remembered.accepted?.version == status.newest { return .holds }
        return remembered.accepted == nil && remembered.secret == nil ? .incomplete : .unchecked
    }

    func load() async {
        do {
            async let remote = TeamKeyAPI.status(token: token, teamId: teamId)
            async let vault = VaultAPI.devices(token: token)
            // Only names a row; without it the row says so and still shows the fingerprint.
            async let people = try? NuphosAPI.teamMembers(token: token, teamId: teamId)
            let (status, devices) = try await (remote, vault)
            if let people = await people {
                members = Dictionary(people.map { ($0.id, $0.displayName) }) { first, _ in first }
            }
            meta = loadMeta(userId)
            enrolled = devices.contains { $0.id == meta?.deviceId && $0.state == .enrolled }
            self.status = status
            let secret = mine?.state == .pending ? try memory.secret(teamId) : nil
            remembered = try memory.team(teamId)
            code = if let secret, let meta { TeamKey.code(publicKey: meta.publicKey, secret: secret) } else { nil }
            loadError = nil
        } catch {
            // A cancelled request throws URLError(.cancelled), not CancellationError (#3620).
            guard !Task.isCancelled else { return }
            loadError = error.localizedDescription
        }
    }

    func request() async throws {
        guard let deviceId = meta?.deviceId else { return }
        try await TeamKeyAPI.request(token: token, teamId: teamId, deviceId: deviceId)
    }

    func remove(_ recipient: TeamKeyAPI.Recipient) async throws {
        try await TeamKeyAPI.remove(token: token, teamId: teamId, recipientId: recipient.id)
    }

    /// Opens this device's copies once after its approval, and checks them.
    func check(unlock: @escaping Unlock = TeamKeyStore.vaultKey(String(localized: "Unlock your Vault to check the team key."))) async throws {
        _ = try await open(try await TeamKeyAPI.status(token: token, teamId: teamId), unlock)
    }

    /// Gives a waiting device every version of the team key, with the code it shows.
    func approve(
        _ recipient: TeamKeyAPI.Recipient, code: String,
        unlock: @escaping Unlock = TeamKeyStore.vaultKey(String(localized: "Unlock your Vault to approve this device."))
    ) async throws {
        let now = try await TeamKeyAPI.status(token: token, teamId: teamId)
        guard let target = now.recipients.first(where: { $0.id == recipient.id }), target.state == .pending,
              let publicKey = Data(base64Encoded: target.publicKey)
        else { throw VaultStore.Failure(String(localized: "That device is no longer waiting for the team key.")) }
        guard let bytes = TeamKey.codeBytes(code) else {
            throw VaultStore.Failure(String(localized: "That is not a device’s code. It has 24 letters and digits."))
        }
        guard let secret = TeamKey.secret(in: bytes, for: publicKey) else {
            throw VaultStore.Failure(String(localized: "That is the code of another device. Nothing was approved."))
        }
        let keys = try await open(now, unlock)
        let wraps = try Dictionary(uniqueKeysWithValues: keys.map { version, key in
            (version, try TeamKey.wrap(key, teamId: teamId, version: version, to: publicKey))
        })
        let proofs = TeamKeyAPI.Proofs(
            holder: try TeamKeyProof.holder(keys, teamId: teamId, publicKey: publicKey),
            confirm: try TeamKeyProof.confirm(keys, teamId: teamId, publicKey: publicKey, secret: secret)
        )
        try await TeamKeyAPI.approve(token: token, teamId: teamId, recipientId: target.id, wraps: wraps, proofs: proofs)
    }

    typealias Unlock = @Sendable (String) throws -> Curve25519.KeyAgreement.PrivateKey

    nonisolated static func vaultKey(_ reason: String) -> Unlock {
        { try VaultDeviceKey.load(for: $0, reason: reason) }
    }

    private func open(_ status: TeamKeyAPI.Status, _ unlock: @escaping Unlock) async throws -> [Int: Data] {
        guard let deviceId = meta?.deviceId else { throw TeamKey.NotHeld() }
        let userId = userId
        let privateKey = try await Task.detached { try unlock(userId) }.value
        do {
            return try status.open(teamId: teamId, deviceId: deviceId, with: privateKey, memory: memory)
        } catch {
            throw VaultStore.Failure(String(localized: "This device was approved but can’t open the team key. Remove it, then request access again."))
        }
    }
}
