import Foundation
import Testing
@testable import nuphos_ios

/// The software a computer's sheet shows, which rows it offers to update and which one runs (#6794).
struct ComputerUpdateTests {
    @Test static func run() throws {
        try listsTheRuntimeThenEachCliButGrok()
        try readsAnUpdateRunningOnOneCli()
        readsAnOlderBackend()
        offersOnlyANewerStableVersion()
        tellsAVersionFromOneThatContainsIt()
        addsTheVersionAFailureLeavesOut()
        try waitsForNuphosToComeBackOnItsVersion()
        print("Computer update passed")
    }

    private static func listsTheRuntimeThenEachCliButGrok() throws {
        let json = #"""
        {"runtimeUpdate":{"state":"available","currentVersion":"0.30.0","latestVersion":"0.31.0","releaseUrl":"https://example.com",
         "targets":["runtime","claude-code"],
         "agents":[{"provider":"claude-code","currentVersion":"2.1.0","latestVersion":"2.2.0"},{"provider":"codex","currentVersion":"0.177.3","latestVersion":"0.177.3"},{"provider":"grok","currentVersion":"1.0.0"}]}}
        """#
        let update = try #require(try JSONDecoder().decode(ComputerUpdate.Status.self, from: Data(json.utf8)).runtimeUpdate)
        let rows = ComputerUpdate.rows(update)
        #expect(rows.map(\.id) == ["runtime", "claude-code", "codex"], "Grok updates itself and has no row")
        #expect(rows.map(\.newer) == [true, true, false])
        #expect(ComputerUpdate.outdated(update))
        #expect(update.targets == ["runtime", "claude-code"])
        #expect(ComputerUpdate.updating(update) == nil)
        #expect(ComputerUpdate.path(teamId: "t1", runtimeId: "local_u1_pc-1_claude-code") == "teams/t1/agent-runtimes/local_u1_pc-1_claude-code")
    }

    private static func readsAnUpdateRunningOnOneCli() throws {
        let json = #"""
        {"runtimeUpdate":{"currentVersion":"0.31.0","latestVersion":"0.31.0",
         "agents":[{"provider":"codex","currentVersion":"0.176.0","latestVersion":"0.177.3","updating":true},{"provider":"pi","currentVersion":"1.9.2","latestVersion":"1.10.0","error":"npm failed"}]}}
        """#
        let update = try #require(try JSONDecoder().decode(ComputerUpdate.Status.self, from: Data(json.utf8)).runtimeUpdate)
        #expect(ComputerUpdate.updating(update)?.id == "codex")
        #expect(ComputerUpdate.rows(update).last?.error == "npm failed")
        let current = try #require(try JSONDecoder().decode(ComputerUpdate.Status.self, from: Data(#"{"runtimeUpdate":{"currentVersion":"0.31.0","latestVersion":"0.31.0","agents":[{"provider":"codex","currentVersion":"0.177.3","latestVersion":"0.177.3"}]}}"#.utf8)).runtimeUpdate)
        #expect(!ComputerUpdate.outdated(current), "nothing newer, so the header shows no Update")
        // A computer that left the list mid-update keeps its last read; the page stops polling for it.
        let updates = ["pc-1": update, "pc-2": current]
        #expect(ComputerUpdate.updating(updates, on: ["pc-1", "pc-2"]) == ["pc-1:codex"])
        #expect(ComputerUpdate.updating(updates, on: ["pc-2"]).isEmpty, "a computer that left the list keeps the poll going")
    }

    private static func readsAnOlderBackend() {
        let old = try? JSONDecoder().decode(ComputerUpdate.Status.self, from: Data(#"{"runtimeUpdate":{"state":"current","currentVersion":"0.30.0"}}"#.utf8))
        #expect(old.flatMap(\.runtimeUpdate).map(ComputerUpdate.rows)?.map(\.id) == ["runtime"], "no agents from an older backend")
        #expect(old?.runtimeUpdate?.targets == nil, "an older backend names no target, so nothing is offered")
        let away = try? JSONDecoder().decode(ComputerUpdate.Status.self, from: Data(#"{"online":false}"#.utf8))
        #expect(away != nil && away?.runtimeUpdate == nil, "a computer that is away has no versions")
    }

    private static func offersOnlyANewerStableVersion() {
        #expect(ComputerUpdate.newer("0.10.0", than: "0.9.9"), "numbers compare, not text")
        #expect(!ComputerUpdate.newer("1.0.0", than: "1.0.0"))
        #expect(!ComputerUpdate.newer("0.9.0", than: "1.0.0"))
        #expect(!ComputerUpdate.newer("2.0.0-beta.1", than: "1.0.0"), "a prerelease is never offered")
        #expect(!ComputerUpdate.newer(nil, than: "1.0.0") && !ComputerUpdate.newer("1.0.0", than: nil))
    }

    private static func tellsAVersionFromOneThatContainsIt() {
        for text in ["Codex is still 1.2.3: npm found nothing newer.", "It stays on 1.2.3.", "1.2.3", "codex@1.2.3 failed", "on v1.2.3, not newer", "目前是1.2.3。"] {
            #expect(ComputerUpdate.names("1.2.3", in: text), "\(text) names 1.2.3")
        }
        for text in ["1.2.30", "11.2.3", "0.1.2.3", "1.2.3.4", "1.2.3-beta.1", "1.2.3+5", "1x2x3", "npm error code ECONNREFUSED", ""] {
            #expect(!ComputerUpdate.names("1.2.3", in: text), "\(text) does not name 1.2.3")
        }
        #expect(!ComputerUpdate.names("1.2", in: "Codex is still 1.2.3"))
        #expect(ComputerUpdate.names("2.0.0-beta.1", in: "Codex is still 2.0.0-beta.1: npm found nothing newer."))
    }

    private static func addsTheVersionAFailureLeavesOut() {
        let unnamed = { (current: String?, error: String?) in ComputerUpdate.Row(id: "codex", current: current, latest: "1.3.0", error: error).unnamed }
        #expect(unnamed("1.2.3", "npm error code ECONNREFUSED") == "1.2.3")
        #expect(unnamed("1.2.3", "Codex is still 1.2.3: npm found nothing newer.") == nil, "the reason says it")
        #expect(unnamed("1.2.3", "") == nil, "with no reason, the sheet says it under the rows")
        #expect(unnamed("1.2.3", nil) == nil, "nothing failed")
        #expect(unnamed(nil, "npm error code ECONNREFUSED") == nil && unnamed("", "npm error code ECONNREFUSED") == nil, "not known")
    }

    private static func waitsForNuphosToComeBackOnItsVersion() throws {
        let decode = { (json: String) in try #require(try JSONDecoder().decode(ComputerUpdate.Status.self, from: Data(json.utf8)).runtimeUpdate) }
        let before = try decode(#"{"runtimeUpdate":{"currentVersion":"0.30.0","latestVersion":"0.31.0"}}"#)
        let back = try decode(#"{"runtimeUpdate":{"currentVersion":"0.31.0","latestVersion":"0.31.0"}}"#)
        let now = Date(timeIntervalSince1970: 1_000_000)
        let restarts = ["pc-1": ComputerUpdate.Restart(version: "0.31.0", since: now.addingTimeInterval(-60))]
        #expect(ComputerUpdate.restarting(restarts, updates: ["pc-1": before], now: now) == restarts, "still on the old version")
        #expect(ComputerUpdate.restarting(restarts, updates: [:], now: now) == restarts, "away, so nothing read yet")
        #expect(ComputerUpdate.restarting(restarts, updates: ["pc-1": back], now: now).isEmpty, "back on the new version")
        #expect(ComputerUpdate.restarting(restarts, updates: ["pc-1": before], now: now.addingTimeInterval(4 * 60)).isEmpty,
                "not back after 5 minutes, so Update is offered again")
    }
}
