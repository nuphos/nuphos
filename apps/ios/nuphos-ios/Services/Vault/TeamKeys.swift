import Foundation

/// The team keys this device has opened, in memory only (nuphos/nuphos#7149). A request that needs one waits
/// while `host` opens it with the Vault, which may ask the person to unlock.
@MainActor
final class TeamKeys {
    static let shared = TeamKeys()

    /// Why this device has no key: what a message reads as, and what a refused send says.
    nonisolated enum Missing {
        case noAccess, locked, failed

        var read: String {
            switch self {
            case .noAccess: String(localized: "Can’t decrypt this message on this device. The device does not hold the team key.")
            case .locked: String(localized: "Locked. Unlock your Vault to read this message.")
            case .failed: String(localized: "Can’t decrypt this message on this device. The team key could not be loaded.")
            }
        }

        var send: String {
            switch self {
            case .noAccess: String(localized: "Not sent. This device needs the team key first. Ask for it in Account, under the team’s name.")
            case .locked: String(localized: "Not sent. Unlock your Vault to send in this end-to-end encrypted team.")
            case .failed: String(localized: "Not sent. The team key could not be loaded. Try again.")
            }
        }
    }

    /// Every version by number, or why there are none.
    nonisolated struct Held {
        var keys: [Int: Data] = [:]
        var missing: Missing?
        var at: ContinuousClock.Instant?
    }

    /// Opens a team's key; set while someone is signed in.
    var host: ((String) async -> Held)?
    /// Tests move the clock.
    var now: () -> ContinuousClock.Instant = { .now }

    /// The teams known to encrypt: turning it on is one way, so they are kept across launches and accounts.
    var encrypted = Set(UserDefaults.standard.stringArray(forKey: encryptedKey) ?? []) {
        didSet { UserDefaults.standard.set(encrypted.sorted(), forKey: Self.encryptedKey) }
    }
    nonisolated private static let encryptedKey = "nuphos.encrypted-teams"

    private var held: [String: Held] = [:]
    private var loading: Task<Held, Never>?
    private var generation = 0

    func encrypts(_ teamId: String) -> Bool { encrypted.contains(teamId) }

    func markEncrypted(_ teamId: String) {
        if !encrypts(teamId) { encrypted.insert(teamId) }
    }

    /// The team's keys, opened one team at a time. A version not held is looked for once a minute. A declined
    /// unlock is asked for again only to send, or after the app was left.
    func keys(_ teamId: String, versions: Set<Int>, sending: Bool = false) async -> Held {
        while true {
            if let held = held[teamId], serves(held, versions, sending) { return held }
            guard let loading else { break }
            _ = await loading.value
        }
        guard let host else { return Held(missing: .failed) }
        let before = generation
        // Its own task: a caller that goes away does not end it for the others waiting.
        let load = Task {
            var loaded = await host(teamId)
            // Keys that no longer open must not replace ones still held.
            if loaded.missing != nil, let kept = held[teamId], kept.missing == nil { loaded = kept }
            loaded.at = now()
            if before == generation { held[teamId] = loaded }
            loading = nil
            return loaded
        }
        loading = load
        return await load.value
    }

    private func serves(_ held: Held, _ versions: Set<Int>, _ sending: Bool) -> Bool {
        if held.missing == nil, versions.isSubset(of: held.keys.keys) { return true }
        if sending { return false }
        if held.missing == .locked { return true }
        return held.at.map { now() - $0 < .seconds(60) } ?? false
    }

    /// Drops every key.
    func lock() {
        generation += 1
        held = [:]
    }

    /// Looks again for keys that were missing.
    func forgetMissing() { held = held.filter { $0.value.missing == nil } }
}
