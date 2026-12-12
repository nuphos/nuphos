import Foundation

/// What a Box's Update brings, from any of its runtimes' status (`GET .../agent-runtimes/:id/status`):
/// the Nuphos runtime and each agent CLI its host runs, installed and latest. Update
/// (`POST .../update`) installs the latest of all of them and restarts the host, which reads its
/// runtimes' models again (#6794). Foundation only, so the tests check it without the app.
enum BoxUpdate {
    struct Status: Decodable, Sendable {
        struct Update: Decodable, Sendable {
            struct Agent: Decodable, Sendable {
                let provider: String
                let currentVersion: String?
                var latestVersion: String? = nil
            }
            let currentVersion: String?
            var latestVersion: String? = nil
            /// Absent from older backends.
            var agents: [Agent]? = nil
        }
        /// Only a Box's runtime that its host reports for has one.
        let runtimeUpdate: Update?
    }

    /// One version line: the Nuphos runtime (`nuphos`) or an agent CLI by its provider.
    struct Row: Equatable, Identifiable {
        let id: String
        let current: String?
        let latest: String?
        var newer: Bool { BoxUpdate.newer(latest, than: current) }
    }

    static let runtime = "nuphos"

    static func path(teamId: String, runtimeId: String) -> String { "teams/\(teamId)/agent-runtimes/\(runtimeId)" }

    static func rows(_ update: Status.Update) -> [Row] {
        [Row(id: runtime, current: update.currentVersion, latest: update.latestVersion)]
            + (update.agents ?? []).map { Row(id: $0.provider, current: $0.currentVersion, latest: $0.latestVersion) }
    }

    /// The backend's `newerRuntimeVersion`: only two stable versions compare.
    static func newer(_ candidate: String?, than current: String?) -> Bool {
        guard let a = stable(candidate), let b = stable(current) else { return false }
        return b.lexicographicallyPrecedes(a)
    }

    private static func stable(_ version: String?) -> [Int]? {
        guard let version, version.wholeMatch(of: #/\d+\.\d+\.\d+/#) != nil else { return nil }
        return version.split(separator: ".").compactMap { Int($0) }
    }
}
