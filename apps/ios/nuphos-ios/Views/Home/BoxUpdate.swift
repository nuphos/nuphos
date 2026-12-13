import Foundation

/// What a Box's software is and what Update brings, from any of its runtimes' status
/// (`GET .../agent-runtimes/:id/status`): the Nuphos runtime and each agent CLI its host runs,
/// installed and latest. Update (`POST .../update`) installs one of them, or all, by `target`.
/// Foundation only, so the tests check it without the app.
enum BoxUpdate {
    struct Status: Decodable, Sendable {
        struct Update: Decodable, Sendable {
            struct Agent: Decodable, Sendable {
                let provider: String
                let currentVersion: String?
                var latestVersion: String? = nil
                /// Its own update is installing it and restarting it in the host.
                var updating: Bool? = nil
                /// Why its last own update failed, until the next one.
                var error: String? = nil
            }
            let currentVersion: String?
            var latestVersion: String? = nil
            /// Absent from older backends.
            var agents: [Agent]? = nil
            /// What one Update can name on its own. Absent where the backend or host updates
            /// everything at once, so only Update all is offered there.
            var targets: [String]? = nil
        }
        /// Only a Box's runtime that its host reports for has one.
        let runtimeUpdate: Update?
    }

    /// One line of the sheet: the Nuphos runtime (`runtime`) or an agent CLI by its provider.
    /// The id is also the `target` that updates it alone.
    struct Row: Equatable, Identifiable {
        let id: String
        let current: String?
        let latest: String?
        var updating = false
        var error: String? = nil
        var newer: Bool { BoxUpdate.newer(latest, than: current) }
    }

    static let runtime = "runtime"
    static let all = "all"

    static func path(teamId: String, runtimeId: String) -> String { "teams/\(teamId)/agent-runtimes/\(runtimeId)" }

    /// Grok updates itself, so it never gets a row.
    static func rows(_ update: Status.Update) -> [Row] {
        [Row(id: runtime, current: update.currentVersion, latest: update.latestVersion)]
            + (update.agents ?? []).filter { $0.provider != "grok" }.map {
                Row(id: $0.provider, current: $0.currentVersion, latest: $0.latestVersion, updating: $0.updating == true, error: $0.error)
            }
    }

    /// Anything to update, for the header's chip.
    static func outdated(_ update: Status.Update) -> Bool { rows(update).contains(where: \.newer) }

    /// The row whose own update is running; one update runs at a time.
    static func updating(_ update: Status.Update?) -> Row? { update.flatMap { rows($0).first(where: \.updating) } }

    /// What the page polls for: the CLI updating on each listed Box, by its device id. A Box that
    /// left the list (deleted or paused) keeps its last read, which must not keep the poll going.
    static func updating(_ updates: [String: Status.Update], on deviceIds: [String]) -> [String] {
        deviceIds.compactMap { id in updating(updates[id]).map { "\(id):\($0.id)" } }
    }

    /// The backend's `newerRuntimeVersion`: only two stable versions compare.
    static func newer(_ candidate: String?, than current: String?) -> Bool {
        guard let a = stable(candidate), let b = stable(current) else { return false }
        return b.lexicographicallyPrecedes(a)
    }

    // MARK: A person's computer (#6798)

    /// Any local runtime's status, which names its CLI as "<provider> <version>".
    struct LocalStatus: Decodable, Sendable {
        var runtimeAdapterVersion: String? = nil
    }

    static func cliVersion(_ status: LocalStatus?) -> String? {
        status?.runtimeAdapterVersion?.split(separator: " ").last.map(String.init)
    }

    /// Desktop's `restartsIntoUpdate`: before 0.133.2 a restart can leave Nuphos Desktop running
    /// without windows and the update not installed, so it is quit by hand instead.
    static func restartsIntoUpdate(_ version: String) -> Bool { !newer("0.133.2", than: version) }

    /// A Restart of Nuphos Desktop asked for here; nothing else notes one on a person's computer.
    struct Restart: Equatable, Sendable {
        let startedAt: Date
        /// The host's `lastSeenAt` when it was asked: the first report on its next connection changes it.
        let lastSeenAt: String?
        var timedOut = false
    }

    /// Desktop's `BOX_RESTART_TIMEOUT_MS`.
    static let restartTimeout: TimeInterval = 300

    /// Desktop's `boxRestartStep`: back once its host reported in on a new connection.
    static func back(_ restart: Restart, online: Bool?, lastSeenAt: String?) -> Bool {
        online == true && lastSeenAt != restart.lastSeenAt
    }

    private static func stable(_ version: String?) -> [Int]? {
        guard let version, version.wholeMatch(of: #/\d+\.\d+\.\d+/#) != nil else { return nil }
        return version.split(separator: ".").compactMap { Int($0) }
    }
}
