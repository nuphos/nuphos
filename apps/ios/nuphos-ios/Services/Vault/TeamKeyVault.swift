#if os(iOS) && !NUPHOS_SHARE_EXTENSION
import CryptoKit
import Security
import UIKit

/// Opens team keys with the signed-in person's Vault key for `TeamKeys`, and drops them at sign-out, when the
/// device locks, and soon after the app is left.
enum TeamKeyVault {
    private static var userId: String?
    private static var leaving: Task<Void, Never>?
    private static var background = UIBackgroundTaskIdentifier.invalid

    static func signedIn(token: String?, userId: String?) {
        let keys = TeamKeys.shared
        if userId != self.userId { keys.lock() }
        self.userId = userId
        guard let token, let userId else { keys.host = nil; return }
        keys.host = { await open(token: token, teamId: $0, userId: userId) }
    }

    private static func open(token: String, teamId: String, userId: String) async -> TeamKeys.Held {
        guard let status = try? await TeamKeyAPI.status(token: token, teamId: teamId) else { return .init(missing: .failed) }
        return await status.hold(teamId: teamId, deviceId: VaultDeviceKey.meta(for: userId)?.deviceId, memory: .device(userId)) {
            try VaultDeviceKey.load(for: userId, reason: String(localized: "Unlock your Vault to open this team’s end-to-end encrypted messages."))
        }
    }

    /// A key outlives a quick look at another app, not more; without time to drop it later it goes now.
    static func appLeft() {
        endBackground()
        background = UIApplication.shared.beginBackgroundTask { drop() }
        guard background != .invalid else { return TeamKeys.shared.lock() }
        leaving = Task {
            try? await Task.sleep(for: .seconds(20))
            if !Task.isCancelled { drop() }
        }
    }

    static func appBack() {
        endBackground()
        TeamKeys.shared.forgetMissing()
    }

    static func drop() {
        TeamKeys.shared.lock()
        endBackground()
    }

    private static func endBackground() {
        leaving?.cancel()
        leaving = nil
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }
}

extension TeamKeyAPI.Status {
    /// The team's keys opened with this device's Vault key; `unlock` asks the person for it.
    func hold(
        teamId: String, deviceId: String?, memory: TeamKeyMemory,
        unlock: @escaping @Sendable () throws -> Curve25519.KeyAgreement.PrivateKey
    ) async -> TeamKeys.Held {
        guard let deviceId, !versions.isEmpty,
              recipients.contains(where: { $0.deviceId == deviceId && $0.state == .approved })
        else { return .init(missing: .noAccess) }
        do {
            let privateKey = try await Task.detached { try unlock() }.value
            return .init(keys: try open(teamId: teamId, deviceId: deviceId, with: privateKey, memory: memory))
        } catch VaultDeviceKey.Failure.cancelled, VaultDeviceKey.Failure.unhandled(errSecInteractionNotAllowed),
                VaultDeviceKey.Failure.unhandled(errSecAuthFailed) {
            return .init(missing: .locked)
        } catch is TeamKey.NotHeld {
            return .init(missing: .noAccess)
        } catch {
            return .init(missing: .failed)
        }
    }
}
#endif
