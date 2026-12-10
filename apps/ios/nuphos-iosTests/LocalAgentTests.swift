import Foundation
import Testing
@testable import nuphos_ios

enum LocalAgentTests {
    @Test static func run() {
        keepsKeysThisBuildDoesNotKnow()
        readsDevicesFromTheCatalog()
        groupsOwnComputersApartFromCloud()
        listsAnOfflineComputerLastAsOneRow()
        describesAComputersAgent()
        saysWhereToSignInBeyondTheComputer()
        detectsALocalAgentWhileItsComputerIsOffline()
        asksWhoeverCanSignIn()
        defaultsToAUsableCloudAgent()
        namesCloudOnlyProviders()
        modelSettingsRemainAvailable()
        measuresWhatIsLeft()
        marksAWindowUsedUpOnlyAtTheLimit()
        saysWhenUsageResets()
        print("Local agents passed")
    }

    private static func asksWhoeverCanSignIn() {
        let teammates = "local_u2_dev1_claude-code"
        #expect(RuntimeInstance.signInAsk(teammates, viewerId: "u1", isAdministrator: true) == "Ask owner")
        #expect(RuntimeInstance.signInAsk("local_u1_dev1_claude-code", viewerId: "u1", isAdministrator: false) == nil)
        // An id that only starts like the viewer's is still someone else's computer.
        #expect(RuntimeInstance.signInAsk("local_u10_dev1_codex", viewerId: "u1", isAdministrator: false) == "Ask owner")
        #expect(RuntimeInstance.signInAsk("rt_team", viewerId: "u1", isAdministrator: false) == "Ask an admin")
        #expect(RuntimeInstance.signInAsk("rt_team", viewerId: "u1", isAdministrator: true) == nil)
        #expect(RuntimeInstance.signInAsk(nil, viewerId: "u1", isAdministrator: false) == nil)
    }

    private static func modelSettingsRemainAvailable() {
        let model = SessionConfigState.Option(id: "model", name: "Model", kind: .model, description: nil, currentValue: "a",
            options: [.init(value: "a", name: "Alpha", description: nil), .init(value: "b", name: "Beta", description: nil)])
        let effort = SessionConfigState.Option(id: "effort", name: "Effort", kind: .effort, description: nil, currentValue: "medium",
            options: [.init(value: "medium", name: "Medium", description: nil)])
        let ready = SessionConfigState(status: .ready, options: [model, effort])
        for status in [SessionConfigState.Status.busy, .dormant, .offline] {
            let retained = SessionConfigState(status: status, options: []).retainingOptions(from: ready)
            #expect(retained.modelTitle == "Alpha")
            #expect(retained.isEditable == (status != .offline))
        }
        #expect(SessionConfigState(status: .unsupported, options: []).retainingOptions(from: ready).options.isEmpty)
        #expect(SessionConfigState(status: .ready, options: []).retainingOptions(from: ready).options.isEmpty)
        var pending = ["model": "a", "effort": "high"]
        pending["model"] = "b"
        #expect(ready.nextSelection(in: &pending, streaming: true) == nil && pending.count == 2)
        let busy = SessionConfigState(status: .busy, options: ready.options)
        #expect(busy.nextSelection(in: &pending, streaming: false) == nil && pending.count == 2)
        let next = ready.nextSelection(in: &pending, streaming: false)
        #expect(next?.id == "model" && next?.value == "b")
        #expect(ready.nextSelection(in: &pending, streaming: false) == nil && pending.isEmpty, "Drop effort choices unsupported by the new model")
        // Before a session exists, the runtime's own choices arrive as session options.
        let config = try! JSONDecoder().decode(SessionConfigState.self, from: Data(#"{"status":"dormant","options":[{"id":"model","name":"Model","kind":"model","currentValue":"default","options":[{"value":"default","name":"Default","description":"Alpha"},{"value":"a","name":"Alpha"},{"value":"b","name":"Beta"}]},{"id":"effort","name":"Effort","kind":"effort","currentValue":"high","options":[{"value":"high","name":"High"}]},{"id":"fast","name":"Fast","kind":"fast","currentValue":"on","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]}]}"#.utf8))
        #expect(config.modelTitle == "Alpha" && config.isEditable && config.isFast)
        #expect(config.hint == nil)
        // #3427: a started conversation offers fast before its session confirms a value; that is not fast.
        let unconfirmed = try! JSONDecoder().decode(SessionConfigState.self, from: Data(#"{"status":"ready","options":[{"id":"fast","name":"Fast","kind":"fast","currentValue":"","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]}]}"#.utf8))
        #expect(!unconfirmed.isFast, "An unconfirmed fast setting is not fast")
        print("Model discovery, retained settings, and queued selection transitions passed")
    }

    private static func keepsKeysThisBuildDoesNotKnow() {
        let stored = JSONValue.parse(#"{"awsRoleIds":["aws-1"],"deviceIds":["mac"],"futureIds":["x"],"updatedAt":"2026-01-01T00:00:00Z","updatedBy":"u1"}"#)!
        var selection = CredentialSelection(json: stored)
        #expect(selection.ids["deviceIds"] == ["mac"])
        #expect(!selection.isBlank)

        selection.ids["awsRoleIds"] = []
        let sent = selection.json
        #expect(sent["futureIds"] == .array([.string("x")]), "unknown keys must round-trip")
        #expect(sent["deviceIds"] == .array([.string("mac")]))
        #expect(sent["awsRoleIds"] == .array([]))
        #expect(sent["updatedAt"] == nil && sent["updatedBy"] == nil)

        let onlyUnknown = CredentialSelection(json: JSONValue.parse(#"{"futureIds":["x"]}"#)!)
        #expect(onlyUnknown.isEmpty && !onlyUnknown.isBlank)

        var cleared = selection
        cleared.clearAll()
        #expect(cleared.isEmpty)
        #expect(cleared.json["futureIds"] == .array([]), "Clear all must revoke keys this build cannot show")
        #expect(cleared.json["deviceIds"] == .array([]))
    }

    private static func readsDevicesFromTheCatalog() {
        let catalog = CredentialCatalog(json: JSONValue.parse(#"{"devices":[{"deviceId":"mac","label":"MacBook","platform":"darwin"}]}"#)!)
        let item = catalog.allItems.first!
        #expect(item.provider.selectionKey == "deviceIds")
        #expect(item.label == "MacBook" && item.detail == "macOS")
        var selection = CredentialSelection()
        selection.toggle(item)
        #expect(selection.json["deviceIds"] == .array([.string("mac")]))
    }

    private static func measuresWhatIsLeft() {
        let left = [-5, 0, 37.4, 99.6, 120].map { RuntimeQuota.Window(label: "5-hour", usedPercent: $0, resetsAt: nil).leftPercent }
        #expect(left == [100, 100, 62, 0, 0])
    }

    // The same threshold as Desktop: 99.5% used floors to 0% left but is not used up yet.
    private static func marksAWindowUsedUpOnlyAtTheLimit() {
        let used = [0, 99, 99.5, 99.99, 100, 120].map { RuntimeQuota.Window(label: "5-hour", usedPercent: $0, resetsAt: nil).isExhausted }
        #expect(used == [false, false, false, false, true, true])
    }

    private static func saysWhenUsageResets() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func reset(_ minutes: Double) -> String? { RuntimeQuota.resetsIn(now.addingTimeInterval(minutes * 60), now: now) }
        #expect(reset(2 * 1440 + 5 * 60 + 59) == "resets in 2d 5h")
        #expect(reset(1440) == "resets in 1d 0h")
        #expect(reset(3 * 60 + 20) == "resets in 3h 20m")
        #expect(reset(60) == "resets in 1h 0m")
        #expect(reset(12) == "resets in 12m")
        // Under a minute still reads as a minute away, never as "0m".
        #expect(reset(0.25) == "resets in 1m")
        #expect(reset(0) == nil && reset(-30) == nil)
        #expect(RuntimeQuota.resetsIn(nil, now: now) == nil)
    }

    private static func agent(_ json: String) -> RuntimeInstance {
        try! JSONDecoder().decode(RuntimeInstance.self, from: json.data(using: .utf8)!)
    }

    private static let macbook = agent(#"{"id":"local_u1_mac","provider":"claude-code","label":"MacBook · Claude Code","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"mac","deviceLabel":"MacBook","signedIn":true}}"#)
    private static let signedOut = agent(#"{"id":"local_u1_pc_codex","provider":"codex","label":"PC · Codex","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"pc","deviceLabel":"PC","signedIn":false}}"#)
    private static let cloud = agent(#"{"id":"rt_1","provider":"claude-code","label":"Team Claude","status":"active","kind":"managed"}"#)

    private static func groupsOwnComputersApartFromCloud() {
        let groups = RuntimeInstance.grouped([cloud, macbook, signedOut])
        #expect(groups.map(\.tier) == [.myComputers, .cloud])
        #expect(groups[0].runtimes.map(\.id) == [macbook.id, signedOut.id])
        #expect(groups[0].tier.title == "My computers" && groups[1].tier.title == "Cloud")
    }

    private static func listsAnOfflineComputerLastAsOneRow() {
        // Desktop's selectorBoxes: a computer whose agents are all offline is one row, after the rest.
        let studio = agent(#"{"id":"local_u1_studio_claude-code","provider":"claude-code","label":"Studio Mac · Claude Code","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"studio","deviceLabel":"Studio Mac","signedIn":true,"online":false}}"#)
        let studioCodex = agent(#"{"id":"local_u1_studio_codex","provider":"codex","label":"Studio Mac · Codex","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"studio","deviceLabel":"Studio Mac","signedIn":false,"online":false}}"#)
        let boxes = SelectorBox.picker([studio, macbook, studioCodex, cloud], devices: [])
        #expect(boxes.map(\.id) == ["device:mac", "cloud", "device:studio"])
        #expect(boxes.map(\.offline) == [false, false, true])
        #expect(boxes[2].agents.count == 2)
    }

    private static func detectsALocalAgentWhileItsComputerIsOffline() {
        // An offline computer is missing from the runtime list, so the share sheet
        // must tell a Local Agent session from its id alone to warn before an invite.
        #expect(RuntimeInstance.isLocalAgent("local_u1_mac"))
        #expect(!RuntimeInstance.isLocalAgent("cloud-claude-code"))
        #expect(!RuntimeInstance.isLocalAgent(nil))
    }

    private static func describesAComputersAgent() {
        #expect(!signedOut.isSelectable)
    }

    /// Those who manage a computer sign its runtime in from the Runtimes page in this app too (#5854).
    private static func saysWhereToSignInBeyondTheComputer() {
        let texts = [AgentChatAPI.Conflict.runtimeLoginRequired.errorDescription ?? "",
                     AgentSignInInstructions(runtime: signedOut).steps,
                     AgentSignInInstructions(runtime: signedOut, teammate: true).steps,
                     AgentSignInInstructions(runtime: cloud).steps]
        for text in texts {
            #expect(text.contains("Runtimes page"), "\(text)")
            #expect(!text.contains("on the computer") && !text.contains("on their computer") && !text.contains("open Nuphos"), "\(text)")
        }
    }

    private static func defaultsToAUsableCloudAgent() {
        #expect(RuntimeInstance.defaultPick([macbook, cloud])?.id == cloud.id)
        #expect(RuntimeInstance.defaultPick([signedOut, macbook])?.id == macbook.id)
        #expect(RuntimeInstance.defaultPick([signedOut]) == nil)
    }

    private static func namesCloudOnlyProviders() {
        let grok = agent(#"{"id":"rt_2","provider":"grok","label":"Team Grok","status":"active","kind":"managed"}"#)
        let antigravity = agent(#"{"id":"rt_3","provider":"antigravity","label":"Team Antigravity","status":"active","kind":"managed"}"#)
        #expect(grok.providerName == "Grok Build" && RuntimeInstance.Provider.logo("grok") == "logo-grok")
        #expect(antigravity.providerName == "Antigravity" && RuntimeInstance.Provider.logo("antigravity") == "logo-antigravity")
        let opencode = agent(#"{"id":"rt_4","provider":"opencode","label":"Team OpenCode","status":"active","kind":"managed"}"#)
        #expect(opencode.providerName == "OpenCode" && RuntimeInstance.Provider.logo("opencode") == "logo-opencode")
        let dsh = agent(#"{"id":"rt_5","provider":"dsh","label":"Team DSH","status":"active","kind":"managed"}"#)
        #expect(dsh.providerName == "DeepSeek Harness" && RuntimeInstance.Provider.logo("dsh") == "logo-deepseek")
    }
}
