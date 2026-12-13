import Foundation
import Testing
@testable import nuphos_ios

/// The software a Box's sheet shows, which rows it offers to update and which one runs (#6794).
struct BoxUpdateTests {
    @Test static func run() throws {
        try listsTheRuntimeThenEachCliButGrok()
        try readsAnUpdateRunningOnOneCli()
        readsAnOlderBackend()
        offersOnlyANewerStableVersion()
        readsTheRestartFromTheDeviceList()
        readsAPersonsComputer()
        followsADesktopRestart()
        print("Box update passed")
    }

    private static func listsTheRuntimeThenEachCliButGrok() throws {
        let json = #"""
        {"runtimeUpdate":{"state":"available","currentVersion":"0.30.0","latestVersion":"0.31.0","releaseUrl":"https://example.com",
         "targets":["runtime","claude-code"],
         "agents":[{"provider":"claude-code","currentVersion":"2.1.0","latestVersion":"2.2.0"},{"provider":"codex","currentVersion":"0.177.3","latestVersion":"0.177.3"},{"provider":"grok","currentVersion":"1.0.0"}]}}
        """#
        let update = try #require(try JSONDecoder().decode(BoxUpdate.Status.self, from: Data(json.utf8)).runtimeUpdate)
        let rows = BoxUpdate.rows(update)
        #expect(rows.map(\.id) == ["runtime", "claude-code", "codex"], "Grok updates itself and has no row")
        #expect(rows.map(\.newer) == [true, true, false])
        #expect(BoxUpdate.outdated(update))
        #expect(update.targets == ["runtime", "claude-code"])
        #expect(BoxUpdate.updating(update) == nil)
        #expect(BoxUpdate.path(teamId: "t1", runtimeId: "local_u1_box-1_claude-code") == "teams/t1/agent-runtimes/local_u1_box-1_claude-code")
    }

    private static func readsAnUpdateRunningOnOneCli() throws {
        let json = #"""
        {"runtimeUpdate":{"currentVersion":"0.31.0","latestVersion":"0.31.0",
         "agents":[{"provider":"codex","currentVersion":"0.176.0","latestVersion":"0.177.3","updating":true},{"provider":"pi","currentVersion":"1.9.2","latestVersion":"1.10.0","error":"npm failed"}]}}
        """#
        let update = try #require(try JSONDecoder().decode(BoxUpdate.Status.self, from: Data(json.utf8)).runtimeUpdate)
        #expect(BoxUpdate.updating(update)?.id == "codex")
        #expect(BoxUpdate.rows(update).last?.error == "npm failed")
        let current = try #require(try JSONDecoder().decode(BoxUpdate.Status.self, from: Data(#"{"runtimeUpdate":{"currentVersion":"0.31.0","latestVersion":"0.31.0","agents":[{"provider":"codex","currentVersion":"0.177.3","latestVersion":"0.177.3"}]}}"#.utf8)).runtimeUpdate)
        #expect(!BoxUpdate.outdated(current), "nothing newer, so the header shows no Update")
        // A Box deleted or paused mid-update keeps its last read; the page stops polling for it.
        let updates = ["box-1": update, "box-2": current]
        #expect(BoxUpdate.updating(updates, on: ["box-1", "box-2"]) == ["box-1:codex"])
        #expect(BoxUpdate.updating(updates, on: ["box-2"]).isEmpty, "A Box that left the list keeps the poll going")
    }

    private static func readsAnOlderBackend() {
        let old = try? JSONDecoder().decode(BoxUpdate.Status.self, from: Data(#"{"runtimeUpdate":{"state":"current","currentVersion":"0.30.0"}}"#.utf8))
        #expect(old.flatMap(\.runtimeUpdate).map(BoxUpdate.rows)?.map(\.id) == ["runtime"], "no agents from an older backend")
        #expect(old?.runtimeUpdate?.targets == nil, "an older backend updates everything at once")
        let away = try? JSONDecoder().decode(BoxUpdate.Status.self, from: Data(#"{"online":false}"#.utf8))
        #expect(away != nil && away?.runtimeUpdate == nil, "a Box that is away has no versions")
    }

    private static func offersOnlyANewerStableVersion() {
        #expect(BoxUpdate.newer("0.10.0", than: "0.9.9"), "numbers compare, not text")
        #expect(!BoxUpdate.newer("1.0.0", than: "1.0.0"))
        #expect(!BoxUpdate.newer("0.9.0", than: "1.0.0"))
        #expect(!BoxUpdate.newer("2.0.0-beta.1", than: "1.0.0"), "a prerelease is never offered")
        #expect(!BoxUpdate.newer(nil, than: "1.0.0") && !BoxUpdate.newer("1.0.0", than: nil))
    }

    private static func readsTheRestartFromTheDeviceList() {
        let decode = { (json: String) in try? JSONDecoder().decode(AgentDevice.self, from: Data(json.utf8)) }
        let updating = decode(#"{"deviceId":"box-1","label":"Box","access":"manage","box":{"state":"running","updateStartedAt":"2026-01-01T00:00:00.000Z"}}"#)
        #expect(updating?.box?.updateStartedAt != nil)
        let idle = decode(#"{"deviceId":"box-1","label":"Box","access":"manage","box":{"state":"running"}}"#)
        #expect(idle != nil && idle?.box?.updateStartedAt == nil)
    }

    /// #6798: a person's computer reports its Nuphos Desktop in the device list and each CLI in its runtime's status.
    private static func readsAPersonsComputer() {
        let decode = { (json: String) in try? JSONDecoder().decode(AgentDevice.self, from: Data(json.utf8)) }
        let ready = decode(#"{"deviceId":"mac-1","label":"Mac","access":"owner","box":null,"online":true,"app":{"version":"0.140.0","update":{"version":"0.141.0","ready":true}}}"#)
        #expect(ready?.restartUpdate == "0.141.0")
        let downloading = decode(#"{"deviceId":"mac-1","label":"Mac","access":"owner","box":null,"app":{"version":"0.140.0","update":{"version":"0.141.0","ready":false}}}"#)
        #expect(downloading?.app?.update != nil && downloading?.restartUpdate == nil, "nothing to restart into until it is downloaded")
        let old = decode(#"{"deviceId":"mac-1","label":"Mac","access":"owner","box":null,"app":{"version":"0.133.1","update":{"version":"0.141.0","ready":true}}}"#)
        #expect(old?.restartUpdate == nil, "before 0.133.2 Nuphos Desktop is quit and reopened by hand")
        let current = decode(#"{"deviceId":"mac-1","label":"Mac","access":"owner","box":null,"app":{"version":"0.141.0"}}"#)
        #expect(current?.app?.version == "0.141.0" && current?.restartUpdate == nil)
        let teammates = decode(#"{"deviceId":"mac-2","label":"Mac","access":"use","box":null}"#)
        #expect(teammates != nil && teammates?.app == nil, "a teammate's computer does not show its Nuphos Desktop")
        #expect(BoxUpdate.restartsIntoUpdate("0.133.2") && !BoxUpdate.restartsIntoUpdate("0.99.0"))

        let status = try? JSONDecoder().decode(BoxUpdate.LocalStatus.self, from: Data(#"{"online":true,"runtimeAdapterVersion":"claude-code 2.1.310"}"#.utf8))
        #expect(BoxUpdate.cliVersion(status) == "2.1.310")
        #expect(BoxUpdate.cliVersion(BoxUpdate.LocalStatus()) == nil, "an offline CLI has no version")
    }

    /// Back once its host reports on a new connection, not while the old one is still up.
    private static func followsADesktopRestart() {
        let restart = BoxUpdate.Restart(startedAt: .now, lastSeenAt: "2026-01-01T00:00:00.000Z")
        #expect(!BoxUpdate.back(restart, online: true, lastSeenAt: "2026-01-01T00:00:00.000Z"), "still the connection it was asked on")
        #expect(!BoxUpdate.back(restart, online: false, lastSeenAt: "2026-01-01T00:05:00.000Z"))
        #expect(BoxUpdate.back(restart, online: true, lastSeenAt: "2026-01-01T00:01:00.000Z"))
    }
}
