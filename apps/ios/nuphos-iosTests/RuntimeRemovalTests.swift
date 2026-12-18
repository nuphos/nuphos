import Foundation
import Testing
@testable import nuphos_ios

/// Removing a runtime follows Desktop's rules (`runtimeRemoval.ts`, `agentPresentation.ts`,
/// `runtimePresentation.ts`): who may remove, which endpoint and `force=true` query item are
/// sent, and what each confirmation dialog explains.
enum RuntimeRemovalTests {
    @Test static func decodesLocalInstanceIdAndBox() throws {
        let data = Data(
            #"{"id":"local_u1_box1_codex_inst-1","provider":"codex","label":"Codex 2 in Computer 1","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"box1","deviceLabel":"Computer 1","agentLabel":"Codex 2","instanceId":"11111111-1111-4111-8111-111111111111","online":false,"signedIn":true,"box":{"provider":"instabox"}}}"#.utf8
        )
        let decoded = try JSONDecoder().decode(RuntimeInstance.self, from: data)
        #expect(decoded.local?.instanceId == "11111111-1111-4111-8111-111111111111")
        #expect(decoded.local?.box?.provider == "instabox")
        #expect(decoded.local?.online == false)
    }

    @Test static func localRemovalIdUsesInstanceIdOrProvider() {
        let defaultCodex = local(.codex, id: "local_u_mac_codex")
        let addedCodex = local(.codex, id: "local_u_mac_codex_1", instanceId: "11111111-1111-4111-8111-111111111111")
        let cloud = teamRuntime(kind: "managed")

        #expect(RuntimeRemoval.localRemovalId(for: defaultCodex) == "codex")
        #expect(RuntimeRemoval.localRemovalId(for: addedCodex) == "11111111-1111-4111-8111-111111111111")
        #expect(RuntimeRemoval.localRemovalId(for: cloud) == nil)
    }

    @Test static func buildsDesktopDeleteRequests() {
        let teamId = "507f1f77bcf86cd799439011"

        let onlineAdded = local(.antigravity, id: "r1", deviceId: "mac-studio", instanceId: "inst-1", online: true)
        #expect(RuntimeRemoval.request(for: onlineAdded, teamId: teamId) == .init(
            path: "agent/devices/mac-studio/agents/inst-1",
            query: [URLQueryItem(name: "teamId", value: teamId)]
        ))

        let offlineDefault = local(.claudeCode, id: "r2", deviceId: "mac-studio", online: false)
        #expect(RuntimeRemoval.request(for: offlineDefault, teamId: teamId) == .init(
            path: "agent/devices/mac-studio/agents/claude-code",
            query: [
                URLQueryItem(name: "teamId", value: teamId),
                URLQueryItem(name: "force", value: "true"),
            ]
        ))

        let unknownOnline = local(.grok, id: "r3", deviceId: "mac-studio", online: nil)
        #expect(RuntimeRemoval.request(for: unknownOnline, teamId: teamId) == .init(
            path: "agent/devices/mac-studio/agents/grok",
            query: [URLQueryItem(name: "teamId", value: teamId)]
        ))

        let managed = teamRuntime(kind: "managed")
        #expect(RuntimeRemoval.request(for: managed, teamId: teamId) == .init(
            path: "teams/\(teamId)/agent-runtimes/team-managed",
            query: []
        ))

        let development = teamRuntime(kind: "development")
        #expect(RuntimeRemoval.request(for: development, teamId: teamId) == nil)
    }

    @Test static func permissionGatingMatchesDesktop() {
        let runtime = local(.codex, id: "r1", deviceId: "mac")

        #expect(SelectorBox.canRemove(runtime, device: device(access: "owner", online: true), administrator: false))
        #expect(SelectorBox.canRemove(runtime, device: device(access: "manage", online: true), administrator: false))
        #expect(SelectorBox.canRemove(runtime, device: device(access: nil, online: true), administrator: false))
        // Offline computers are still removable (queued on backend with force=true).
        #expect(SelectorBox.canRemove(runtime, device: device(access: "owner", online: false), administrator: false))
        // Use-only access cannot remove, even for a team administrator.
        #expect(!SelectorBox.canRemove(runtime, device: device(access: "use", online: true), administrator: true))
        // Unlisted device cannot remove.
        #expect(!SelectorBox.canRemove(runtime, device: nil, administrator: true))

        // Cloud runtimes belong to team administrators; development runtimes are never removable.
        #expect(SelectorBox.canRemove(teamRuntime(kind: "managed"), device: nil, administrator: true))
        #expect(!SelectorBox.canRemove(teamRuntime(kind: "managed"), device: nil, administrator: false))
        #expect(!SelectorBox.canRemove(teamRuntime(kind: "development"), device: nil, administrator: true))
    }

    @Test static func confirmationCopyMatchesDesktopBranches() {
        let linkedDefault = local(.codex, id: "r1", label: "Codex", deviceLabel: "MacBook Air", online: true)
        #expect(RuntimeRemoval.description(for: linkedDefault) ==
            "This removes Codex and its settings from MacBook Air. The CLI sign-in on MacBook Air is yours and stays.")

        let nonLinkedDefault = local(.grok, id: "r2", label: "Grok Build", deviceLabel: "MacBook Air", online: true)
        #expect(RuntimeRemoval.description(for: nonLinkedDefault) ==
            "This removes the runtime and its sign-in from MacBook Air. Your conversation history stays in Nuphos.")

        let offlineAdded = local(.codex, id: "r3", label: "Codex 2", deviceLabel: "MacBook Air", instanceId: "inst-1", online: false)
        #expect(RuntimeRemoval.description(for: offlineAdded) ==
            "MacBook Air is offline. The runtime leaves this team now, and MacBook Air deletes it and its sign-in the next time it connects.")

        let onlineAdded = local(.codex, id: "r4", label: "Codex 2", deviceLabel: "MacBook Air", instanceId: "inst-1", online: true)
        #expect(RuntimeRemoval.description(for: onlineAdded) ==
            "This removes the runtime and its sign-in from MacBook Air. Your conversation history stays in Nuphos.")

        let boxCodex = local(.codex, id: "r5", label: "Codex", deviceLabel: "Computer 1", online: true, boxProvider: "instabox")
        #expect(RuntimeRemoval.description(for: boxCodex) ==
            "This signs Codex out on Computer 1 and deletes its settings there. Tasks on it stop working; their history stays in Nuphos.")

        let boxClaude = local(.claudeCode, id: "r6", label: "Claude Code", deviceLabel: "Computer 1", online: true)
        #expect(RuntimeRemoval.description(for: boxClaude, isBox: true) ==
            "This signs Claude Code out on Computer 1 and deletes its CLI history and settings there. Tasks on it stop working; their history stays in Nuphos.")
    }

    // MARK: - Fixtures

    private static func local(
        _ provider: RuntimeInstance.Provider,
        id: String,
        label: String = "Runtime",
        deviceId: String = "mac",
        deviceLabel: String = "Mac",
        instanceId: String? = nil,
        online: Bool? = true,
        boxProvider: String? = nil
    ) -> RuntimeInstance {
        RuntimeInstance(
            id: id,
            provider: provider,
            label: label,
            status: .active,
            kind: "local",
            local: .init(
                ownerUserId: "u1",
                deviceId: deviceId,
                deviceLabel: deviceLabel,
                online: online,
                signedIn: true,
                instanceId: instanceId,
                box: boxProvider.map { .init(provider: $0) }
            )
        )
    }

    private static func teamRuntime(kind: String) -> RuntimeInstance {
        RuntimeInstance(
            id: "team-\(kind)",
            provider: .codex,
            label: "Team Codex",
            status: .active,
            kind: kind,
            local: nil
        )
    }

    private static func device(access: String?, online: Bool?) -> AgentDevice {
        let accessJSON = access.map { #""access":"\#($0)","# } ?? ""
        let onlineJSON = online.map { #""online":\#($0 ? "true" : "false"),"# } ?? ""
        return try! JSONDecoder().decode(AgentDevice.self, from: Data(
            #"{"deviceId":"mac","label":"Mac",\#(accessJSON)\#(onlineJSON)"metricsStatus":"offline","metrics":null}"#.utf8
        ))
    }
}
