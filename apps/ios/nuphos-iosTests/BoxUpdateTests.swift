import Foundation
import Testing
@testable import nuphos_ios

/// The versions a Box's Versions page shows, and when it offers newer ones (#6794).
struct BoxUpdateTests {
    @Test static func run() throws {
        try listsTheRuntimeThenEachAgentCli()
        readsAnOlderBackend()
        offersOnlyANewerStableVersion()
        readsTheRestartFromTheDeviceList()
        print("Box update passed")
    }

    private static func listsTheRuntimeThenEachAgentCli() throws {
        let json = #"""
        {"runtimeUpdate":{"state":"available","currentVersion":"0.30.0","latestVersion":"0.31.0","releaseUrl":"https://example.com",
         "agents":[{"provider":"claude-code","currentVersion":"2.1.0","latestVersion":"2.2.0"},{"provider":"grok","currentVersion":"1.0.0"}]}}
        """#
        let status = try JSONDecoder().decode(BoxUpdate.Status.self, from: Data(json.utf8))
        let rows = BoxUpdate.rows(try #require(status.runtimeUpdate))
        #expect(rows.map(\.id) == ["nuphos", "claude-code", "grok"])
        #expect(rows.map(\.newer) == [true, true, false], "an agent the update does not version shows no newer one")
        #expect(BoxUpdate.path(teamId: "t1", runtimeId: "local_u1_box-1_claude-code") == "teams/t1/agent-runtimes/local_u1_box-1_claude-code")
    }

    private static func readsAnOlderBackend() {
        let old = try? JSONDecoder().decode(BoxUpdate.Status.self, from: Data(#"{"runtimeUpdate":{"state":"current","currentVersion":"0.30.0"}}"#.utf8))
        #expect(old.flatMap(\.runtimeUpdate).map(BoxUpdate.rows)?.map(\.id) == ["nuphos"], "no agents from an older backend")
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
}
