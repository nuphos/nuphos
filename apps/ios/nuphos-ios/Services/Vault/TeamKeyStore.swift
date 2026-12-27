import CryptoKit
import Foundation
import Observation

/// A team's key as seen from this device: asking for it, and an administrator approving the devices that
/// asked. An opened key lives only inside `approve`.
@MainActor
@Observable
final class TeamKeyStore {
    enum Access: Equatable {
        /// The team has no key: an administrator creates it on a computer.
        case noTeamKey
        /// This device is not approved in the person's Vault yet, which asking for the key needs.
        case needsVault
        case canRequest, waiting, holds
        /// Approved, but without a copy of every version.
        case incomplete
    }

    private(set) var status: TeamKeyAPI.Status?
    private(set) var members: [String: String] = [:]
    private(set) var loadError: String?
    private var enrolled = false
    private var deviceId: String?

    private let token: String
    private let teamId: String
    private let userId: String
    private let loadMeta: (String) -> VaultDeviceKey.Meta?

    /// `loadMeta` is where this device's key is looked up; tests that have no Keychain pass their own.
    init(
        token: String, teamId: String, userId: String,
        loadMeta: @escaping (String) -> VaultDeviceKey.Meta? = VaultDeviceKey.meta(for:)
    ) {
        self.token = token
        self.teamId = teamId
        self.userId = userId
        self.loadMeta = loadMeta
    }

    var mine: TeamKeyAPI.Recipient? { status?.recipients.first { $0.deviceId == deviceId } }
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
        return status.versions.allSatisfy { $0.wraps.contains { $0.recipientId == mine.id } } ? .holds : .incomplete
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
            deviceId = loadMeta(userId)?.deviceId
            enrolled = devices.contains { $0.id == deviceId && $0.state == .enrolled }
            self.status = status
            loadError = nil
        } catch {
            // A cancelled request throws URLError(.cancelled), not CancellationError (#3620).
            guard !Task.isCancelled else { return }
            loadError = error.localizedDescription
        }
    }

    func request() async throws {
        guard let deviceId else { return }
        try await TeamKeyAPI.request(token: token, teamId: teamId, deviceId: deviceId)
    }

    func remove(_ recipient: TeamKeyAPI.Recipient) async throws {
        try await TeamKeyAPI.remove(token: token, teamId: teamId, recipientId: recipient.id)
    }

    /// Gives `compared` every version of the team key, wrapped for it on this device. The state is read again
    /// first, and only the key whose fingerprint the person compared is accepted: one swapped in since is refused.
    func approve(
        _ compared: TeamKeyAPI.Recipient,
        unlock: @escaping @Sendable (String) throws -> Curve25519.KeyAgreement.PrivateKey = {
            try VaultDeviceKey.load(for: $0, reason: String(localized: "Unlock your Vault to approve this device."))
        }
    ) async throws {
        guard let deviceId else { throw TeamKey.NotHeld() }
        let userId = userId
        let privateKey = try await Task.detached { try unlock(userId) }.value
        let now = try await TeamKeyAPI.status(token: token, teamId: teamId)
        guard let target = now.recipients.first(where: { $0.id == compared.id }),
              target.state == .pending, target.publicKey == compared.publicKey,
              let publicKey = Data(base64Encoded: compared.publicKey)
        else {
            throw VaultStore.Failure(String(localized: "That request changed after you opened it. Nothing was approved."))
        }
        let keys: [Int: Data]
        do {
            keys = try TeamKey.open(
                teamId: teamId, deviceId: deviceId,
                recipients: now.recipients.map { .init(id: $0.id, deviceId: $0.deviceId, approved: $0.state == .approved) },
                versions: now.versions.map { version in
                    .init(version: version.version, wraps: Dictionary(version.wraps.map { ($0.recipientId, $0.wrapped) }) { first, _ in first })
                },
                with: privateKey
            )
        } catch {
            throw VaultStore.Failure(String(localized: "This device was approved but can’t open the team key. Remove it, then request access again."))
        }
        let wraps = try Dictionary(uniqueKeysWithValues: keys.map { version, key in
            (version, try TeamKey.wrap(key, teamId: teamId, version: version, to: publicKey))
        })
        try await TeamKeyAPI.approve(token: token, teamId: teamId, recipientId: compared.id, wraps: wraps)
    }
}
