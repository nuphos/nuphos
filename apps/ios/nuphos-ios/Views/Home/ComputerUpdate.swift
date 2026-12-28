import Foundation

/// What a computer's software is and what Update brings, from any of its runtimes' status
/// (`GET .../agent-runtimes/:id/status`): the Nuphos runtime and each agent CLI its host runs,
/// installed and latest. Update (`POST .../update`) installs one of them by `target`.
/// Foundation only, so the tests check it without the app.
enum ComputerUpdate {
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
            /// What one Update can name. Absent from older backends, so nothing is offered there.
            var targets: [String]? = nil
        }
        /// Only a computer whose host reports, while it is online, has one.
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
        var newer: Bool { ComputerUpdate.newer(latest, than: current) }
        /// The version a failed update left it on, when the computer's reason does not name it.
        var unnamed: String? {
            guard let error, !error.isEmpty, let current, !current.isEmpty, !ComputerUpdate.names(current, in: error) else { return nil }
            return current
        }
    }

    /// Nuphos restarting on a computer into `version`, from an Update asked here.
    struct Restart: Equatable {
        let version: String
        let since: Date
    }

    static let runtime = "runtime"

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

    /// What the page polls for: the CLI updating on each listed computer, by its device id. A
    /// computer that left the list keeps its last read, which must not keep the poll going.
    static func updating(_ updates: [String: Status.Update], on deviceIds: [String]) -> [String] {
        deviceIds.compactMap { id in updating(updates[id]).map { "\(id):\($0.id)" } }
    }

    /// The restarts still underway: not back on their version yet, for at most 5 minutes, after
    /// which one that has not come back will not on its own and Update is offered again.
    static func restarting(_ restarts: [String: Restart], updates: [String: Status.Update], now: Date = .now) -> [String: Restart] {
        restarts.filter { id, restart in
            updates[id]?.currentVersion != restart.version && now.timeIntervalSince(restart.since) < 5 * 60
        }
    }

    /// The backend's `newerRuntimeVersion`: only two stable versions compare.
    static func newer(_ candidate: String?, than current: String?) -> Bool {
        guard let a = stable(candidate), let b = stable(current) else { return false }
        return b.lexicographicallyPrecedes(a)
    }

    /// Whether `text` names this very version: 1.2 is not named by 1.2.3, nor 1.2.3 by 1.2.3-beta.1.
    static func names(_ version: String, in text: String) -> Bool {
        let exact = #"(?<![0-9A-Za-z.+-])v?"# + NSRegularExpression.escapedPattern(for: version) + #"(?![0-9A-Za-z+-]|\.[0-9A-Za-z])"#
        return text.range(of: exact, options: .regularExpression) != nil
    }

    private static func stable(_ version: String?) -> [Int]? {
        guard let version, version.wholeMatch(of: #/\d+\.\d+\.\d+/#) != nil else { return nil }
        return version.split(separator: ".").compactMap { Int($0) }
    }
}
