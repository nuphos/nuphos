import CoreText
import Foundation
import Testing
@testable import nuphos_ios

enum LocalAgentTests {
    @Test static func run() {
        keepsKeysThisBuildDoesNotKnow()
        readsDevicesFromTheCatalog()
        groupsOwnComputersApartFromCloud()
        listsAnOfflineComputerLastAsOneRow()
        leavesOutARuntimeReportedSignedOut()
        saysAnAbsentAgentIsUnavailableNotOffline()
        describesAComputersAgent()
        saysWhereToSignInBeyondTheComputer()
        detectsALocalAgentWhileItsComputerIsOffline()
        asksWhoeverCanSignIn()
        asksOnTheRefusedMessage()
        defaultsToAUsableCloudAgent()
        namesCloudOnlyProviders()
        modelSettingsRemainAvailable()
        measuresWhatIsLeft()
        marksAWindowUsedUpOnlyAtTheLimit()
        tintsUsageFromEightyAndNinetyFive()
        saysWhenUsageResets()
        namesTheFamilyAntigravityMeters()
        showsTheFamilyTheModelDrawsOn()
        neverWrapsUsageInsideTheTime()
        print("Local agents passed")
    }

    /// #6055: the answer to Ask owner lives on the session, so the rows that offer it,
    /// the Not sent bubble and the error line, both redraw from it and stop offering it again.
    @Test(.timeLimit(.minutes(1))) @MainActor static func keepsTheAskOnTheSession() async {
        URLProtocol.registerClass(SignInRequests.self)
        defer { URLProtocol.unregisterClass(SignInRequests.self) }
        let session = ChatSession(token: "token", teamId: "team", sessionId: "asks")
        let row = HintRow.Ask(label: "Ask owner", reply: { session.signInAsk }, action: {})
        let redrawn = Flag()
        withObservationTracking { _ = session.signInAsk } onChange: { redrawn.on = true }
        await session.askSignIn(runtimeId: "rt-asked")
        #expect(redrawn.on, "A row reading the answer redraws when it arrives")
        #expect(session.signInAsk?.runtimeId == "rt-asked")
        #expect(row.asked, "A row built before the answer shows it, so it cannot ask twice")
        #expect(row.status?.hasPrefix("Asked Alex") == true)
        await session.askSignIn(runtimeId: "rt-refused")
        #expect(session.signInAsk?.asked == false, "A failed ask can be tried again")
        #expect(row.status?.isEmpty == false, "and says why it failed")
    }

    final class Flag: @unchecked Sendable { nonisolated(unsafe) var on = false }

    /// Answers sign-in asks: `rt-asked` names Alex, any other runtime is refused.
    final class SignInRequests: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.path.hasSuffix("/sign-in-requests") == true
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let asked = request.url!.pathComponents.contains("rt-asked")
            let response = HTTPURLResponse(url: request.url!, statusCode: asked ? 200 : 403, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data((asked ? #"{"askedName":"Alex"}"# : #"{"error":"Not allowed."}"#).utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    /// #6055: a manager opening a signed-out agent's chat before any page read the devices,
    /// as from a push or the Inbox, is not told to ask the owner.
    @Test(.timeLimit(.minutes(1))) @MainActor static func readsTheDevicesForAManagerWhoOpensTheChat() async {
        URLProtocol.registerClass(ManagedComputer.self)
        defer { URLProtocol.unregisterClass(ManagedComputer.self) }
        let store = AgentStore(token: "token", loadsHistory: false)
        store.select(team: try! JSONDecoder().decode(Team.self, from: Data(#"{"id":"team-6055","name":"Demo Studio"}"#.utf8)))
        for _ in 0..<200 where !store.runtimesLoaded { try? await Task.sleep(for: .milliseconds(25)) }
        let runtime = store.runtimes.first?.id
        #expect(runtime == "local_u2_dev1_claude-code")
        #expect(!store.agentDevicesLoaded, "The chat opens before any page read the devices")
        // What the chat's devices task does.
        if RuntimeInstance.devicesToRead(runtime, runtimes: store.runtimes, error: nil) != nil {
            await store.loadAgentDevices(metrics: false)
        }
        let ask = ChatRow.failed(error: AgentChatAPI.Conflict.runtimeLoginRequired.errorDescription).signInAsk(error: AgentChatAPI.Conflict.runtimeLoginRequired.errorDescription, runtimeId: runtime,
                                           runtimes: store.runtimes, devices: store.agentDevicesLoaded ? store.agentDevices : nil,
                                           isAdministrator: false)
        #expect(ask == nil, "Someone who manages the computer signs it in")
    }

    /// The team `team-6055`: an online computer whose agent is signed out, which the viewer manages.
    final class ManagedComputer: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.absoluteString.contains("team-6055") == true
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let body = switch request.url!.lastPathComponent {
            case "agent-runtimes": #"{"runtimes":[{"id":"local_u2_dev1_claude-code","provider":"claude-code","label":"Claude Code","status":"active","kind":"local","local":{"ownerUserId":"u2","deviceId":"dev1","deviceLabel":"Studio Mac","online":true,"signedIn":false}}]}"#
            case "devices": #"{"devices":[{"deviceId":"dev1","label":"Studio Mac","access":"manage"}]}"#
            default: ""
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: body.isEmpty ? 404 : 200, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data((body.isEmpty ? "{}" : body).utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private static func asksOnTheRefusedMessage() {
        // #6055: a send the signed-out agent refused shows as the Not sent bubble, in place of the error line, so it asks there.
        let runtime = "local_u2_dev1_claude-code"
        let runtimes = [RuntimeInstance(id: runtime, provider: .claudeCode, label: "Claude Code", status: .active, kind: "local",
                                        local: .init(ownerUserId: "u2", deviceId: "dev1", deviceLabel: "Studio Mac", signedIn: false))]
        func ask(_ access: String, error: String? = AgentChatAPI.Conflict.runtimeLoginRequired.errorDescription) -> String? {
            ChatRow.failed(error: error).signInAsk(error: error, runtimeId: runtime, runtimes: runtimes,
                                     devices: [AgentDevice(deviceId: "dev1", label: "Studio Mac", access: access, box: nil, metricsStatus: nil, metrics: nil)],
                                     isAdministrator: false)
        }
        #expect(ask("manage") == nil, "Someone who manages the computer signs it in")
        #expect(ask("use") == nil, "Whoever it is shared with signs it in (#7535)")
        #expect(ask("use", error: "Busy.") == nil, "Refused for another reason")
    }

    private static func asksWhoeverCanSignIn() {
        // #6055: the computer's access decides, as on the Runtimes page, whoever the runtime id names.
        let runtime = "local_u2_dev1_claude-code"
        let runtimes = [RuntimeInstance(id: runtime, provider: .claudeCode, label: "Claude Code", status: .active, kind: "local",
                                        local: .init(ownerUserId: "u2", deviceId: "dev1", deviceLabel: "Studio Mac", signedIn: false))]
        func devices(_ access: String) -> [AgentDevice] {
            [AgentDevice(deviceId: "dev1", label: "Studio Mac", access: access, box: nil, metricsStatus: nil, metrics: nil)]
        }
        func ask(_ devices: [AgentDevice]?, in catalog: [RuntimeInstance]? = nil, administrator: Bool = false) -> String? {
            RuntimeInstance.signInAsk(runtime, runtimes: catalog ?? runtimes, devices: devices, isAdministrator: administrator)
        }
        #expect(ask(devices("owner")) == nil)
        #expect(ask(devices("manage")) == nil, "Someone who manages the computer signs it in, though its id names the owner")
        #expect(ask(devices("use")) == nil, "Whoever it is shared with signs it in (#7535)")
        #expect(ask([], administrator: true) == "Ask owner", "A team role grants nothing on a computer")
        #expect(ask(nil) == "Ask owner", "Devices not loaded yet: not manageable")
        #expect(ask([]) == "Ask owner", "A computer the device list does not have")
        #expect(ask(devices("manage"), in: []) == "Ask owner", "A runtime the catalog does not list")
        #expect(RuntimeInstance.signInAsk("rt_team", runtimes: runtimes, devices: nil, isAdministrator: false) == "Ask an administrator")
        #expect(RuntimeInstance.signInAsk("rt_team", runtimes: runtimes, devices: nil, isAdministrator: true) == nil)
        #expect(RuntimeInstance.signInAsk(nil, runtimes: runtimes, devices: nil, isAdministrator: false) == nil)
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
        let used = [0, 95, 99.5, 99.99, 100, 120].map { RuntimeQuota.Window(label: "5-hour", usedPercent: $0, resetsAt: nil).isExhausted }
        #expect(used == [false, false, false, false, true, true])
    }

    private static func tintsUsageFromEightyAndNinetyFive() {
        let tints = [79.9, 80, 94.9, 95, 99.9, 100].map { RuntimeQuota.Window(label: "5-hour", usedPercent: $0, resetsAt: nil).labelTint }
        #expect(tints == [nil, Theme.warning, Theme.warning, Theme.danger, Theme.danger, Theme.danger])
    }

    /// #8195: the names are the backend's own, read out of its window labels as Desktop does.
    private static func namesTheFamilyAntigravityMeters() {
        func family(_ provider: String?, _ windows: [(String, Int)], available: Bool = true) -> String? {
            var body: [String: Any] = ["runtimeId": "rt", "available": available,
                                       "windows": windows.map { ["label": $0.0, "usedPercent": $0.1] }]
            body["provider"] = provider
            return try! JSONDecoder().decode(RuntimeQuota.self, from: JSONSerialization.data(withJSONObject: body)).tightestFamily
        }
        #expect(family("antigravity", [("Gemini · 5-hour", 4), ("Claude & GPT · Weekly", 100)]) == "Claude & GPT")
        #expect(family("antigravity", [("Gemini · 5-hour", 38), ("Claude & GPT · Weekly", 12)]) == "Gemini")
        #expect(family("antigravity", [("Gemini Argon · Weekly", 50)]) == "Gemini Argon")
        #expect(family("antigravity", [("Weekly", 50)]) == nil && family("antigravity", [("Rolling window", 50)]) == nil)
        #expect(family("antigravity", []) == nil)
        #expect(family("antigravity", [("Gemini · 5-hour", 100)], available: false) == nil)
        // Every other runtime, and a backend that names no provider, reads as before.
        #expect(family("claude-code", [("Weekly · Opus", 60)]) == nil && family("opencode", [("Free credit", 60)]) == nil)
        #expect(family(nil, [("Gemini · Weekly", 60)]) == nil)
    }

    /// #9378: one family running out does not stop the other, so it does not hide it either.
    private static func showsTheFamilyTheModelDrawsOn() {
        func quota(gemini: Int, others: Int, provider: String = "antigravity") -> RuntimeQuota {
            let windows = [("gemini-5h", "Gemini · 5-hour", gemini), ("gemini-weekly", "Gemini · Weekly", 1),
                           ("3p-5h", "Claude & GPT · 5-hour", 2), ("3p-weekly", "Claude & GPT · Weekly", others)]
            let body: [String: Any] = ["runtimeId": "rt", "provider": provider, "available": true,
                                       "windows": windows.map { ["id": $0.0, "label": $0.1, "usedPercent": $0.2] }]
            return try! JSONDecoder().decode(RuntimeQuota.self, from: JSONSerialization.data(withJSONObject: body))
        }
        func shown(_ quota: RuntimeQuota) -> String { "\(quota.tightestFamily ?? "") \(quota.tightest?.leftPercent ?? -1)" }
        #expect(shown(quota(gemini: 15, others: 100).withMostLeft) == "Gemini 85")
        #expect(shown(quota(gemini: 38, others: 12).withMostLeft) == "Claude & GPT 88")
        #expect(shown(quota(gemini: 100, others: 100).withMostLeft) == "Gemini 0")
        let spent = quota(gemini: 15, others: 100)
        #expect(shown(spent.forModel("Gemini 4 Argon")) == "Gemini 85")
        for model in ["claude-sonnet-4-6", "gpt-oss-120b"] { #expect(shown(spent.forModel(model)) == "Claude & GPT 0", "\(model)") }
        for model in [nil, "", "default"] { #expect(shown(spent.forModel(model)) == "Claude & GPT 0", "\(model ?? "nil")") }
        let other = quota(gemini: 15, others: 100, provider: "opencode")
        #expect(other.forModel("gemini-3-flash").windows.count == 4 && other.withMostLeft.windows.count == 4)
    }

    /// #8195: at every width that fits the time, no line breaks inside it, in the words of each language.
    private static func neverWrapsUsageInsideTheTime() {
        let font = CTFontCreateUIFontForLanguage(.system, 12, nil)!
        func typesetter(_ text: String) -> CTTypesetter {
            CTTypesetterCreateWithAttributedString(NSAttributedString(string: text, attributes: [.init(kCTFontAttributeName as String): font]))
        }
        func width(_ text: String) -> Double {
            CTLineGetTypographicBounds(CTTypesetterCreateLine(typesetter(text), CFRange()), nil, nil, nil)
        }
        func splits(_ time: String, in text: String) -> Bool {
            let setter = typesetter(text), length = (text as NSString).length, held = (text as NSString).range(of: time)
            #expect(held.length > 0, "\(text)")
            return stride(from: width(time) + 1, to: width(text), by: 2).contains { limit in
                var start = 0
                while start < length {
                    start += CTTypesetterSuggestLineBreak(setter, start, limit)
                    if start > held.location && start < NSMaxRange(held) { return true }
                }
                return false
            }
        }
        for (reset, time) in [
            ("resets in 2h 12m", "2h 12m"), ("3h 20m", "3h 20m"), ("se restablece en 2 d 5 h", "2 d 5 h"),
            ("direset dalam 2 j 12 m", "2 j 12 m"), ("2 小時 12 分後重設", "2 小時 12 分"), ("2 天 5 小时后重置", "2 天 5 小时"),
            ("12 分钟", "12 分钟"), ("2 時間 12 分後にリセット", "2 時間 12 分"), ("2日5時間", "2日5時間"),
            ("2시간 12분 후 재설정", "2시간 12분"), ("รีเซ็ตใน 2 ชม. 12 นาที", "2 ชม. 12 นาที"),
        ] {
            let kept = RuntimeQuota.keepingTimeWhole(reset)
            let whole = time.map { $0 == " " ? "\u{A0}" : String($0) }.joined(separator: "\u{2060}")
            // Only the time changes: the words around it still wrap.
            #expect(kept == reset.replacingOccurrences(of: time, with: whole), "\(reset)")
            let before = "Claude & GPT · Limit reached · "
            #expect(splits(time, in: before + reset) && !splits(whole, in: before + kept), "\(reset)")
        }
        #expect(RuntimeQuota.keepingTimeWhole("soon") == "soon")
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
    private static let cloud = agent(#"{"id":"rt_1","provider":"claude-code","label":"Team Claude","status":"active","kind":"development"}"#)

    private static func groupsOwnComputersApartFromCloud() {
        let groups = RuntimeInstance.grouped([cloud, macbook, signedOut])
        #expect(groups.map(\.tier) == [.myComputers, .cloud])
        #expect(groups[0].runtimes.map(\.id) == [macbook.id, signedOut.id])
        #expect(groups[0].tier.title == "My computers" && groups[1].tier.title == "Cloud")
    }

    private static func listsAnOfflineComputerLastAsOneRow() {
        // Desktop's selectorBoxes: a computer whose agents are all offline is one row, after the rest.
        let studio = agent(#"{"id":"local_u1_studio_claude-code","provider":"claude-code","label":"Studio Mac · Claude Code","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"studio","deviceLabel":"Studio Mac","signedIn":true,"online":false}}"#)
        let studioCodex = agent(#"{"id":"local_u1_studio_codex","provider":"codex","label":"Studio Mac · Codex","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"studio","deviceLabel":"Studio Mac","online":false}}"#)
        let boxes = SelectorBox.picker([studio, macbook, studioCodex, cloud], devices: [], selectedId: nil)
        #expect(boxes.map(\.id) == ["device:mac", "runtime:rt_1", "device:studio"])
        #expect(boxes.map(\.offline) == [false, false, true])
        #expect(boxes[2].agents.count == 2)
    }

    private static func leavesOutARuntimeReportedSignedOut() {
        func codex(_ signedIn: String) -> RuntimeInstance {
            agent(#"{"id":"codex","provider":"codex","label":"Codex","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"mac","deviceLabel":"MacBook"\#(signedIn)}}"#)
        }
        func listed(_ signedIn: String, selectedId: String? = nil) -> [String] {
            SelectorBox.picker([macbook, codex(signedIn), signedOut], devices: [], selectedId: selectedId).flatMap(\.agents).map(\.id)
        }
        #expect(listed(#","signedIn":false"#) == [macbook.id])
        // Unknown is not signed out, and signed in again is back.
        #expect(listed("") == [macbook.id, "codex"] && listed(#","signedIn":null"#) == [macbook.id, "codex"])
        #expect(listed(#","signedIn":true"#) == [macbook.id, "codex"])
        // The selected one stays, to be signed in again, and only that one.
        #expect(listed(#","signedIn":false"#, selectedId: "codex") == [macbook.id, "codex"])
    }

    /// #8830: the computer is connected, so neither the chat, the picker nor removal calls it offline.
    private static func saysAnAbsentAgentIsUnavailableNotOffline() {
        let gone = agent(#"{"id":"local_u1_studio_grok","provider":"grok","label":"Studio Mac · Grok","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"studio","deviceLabel":"Studio Mac","signedIn":true,"online":false,"probeError":"Grok Build is not installed on this computer."}}"#)
        let presence = ComputerPresence.of(gone.local, devices: [])
        #expect(presence != .offline && presence != .online)
        #expect(SelectorBox.picker([gone], devices: [], selectedId: nil).map(\.offline) == [false])
        #expect(!RuntimeRemoval.description(for: gone).contains("is offline"))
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
        let grok = agent(#"{"id":"rt_2","provider":"grok","label":"Team Grok","status":"active","kind":"development"}"#)
        let antigravity = agent(#"{"id":"rt_3","provider":"antigravity","label":"Team Antigravity","status":"active","kind":"development"}"#)
        #expect(grok.providerName == "Grok Build" && RuntimeInstance.Provider.logo("grok") == "logo-grok")
        #expect(antigravity.providerName == "Antigravity" && RuntimeInstance.Provider.logo("antigravity") == "logo-antigravity")
        let opencode = agent(#"{"id":"rt_4","provider":"opencode","label":"Team OpenCode","status":"active","kind":"development"}"#)
        #expect(opencode.providerName == "OpenCode" && RuntimeInstance.Provider.logo("opencode") == "logo-opencode")
        let dsh = agent(#"{"id":"rt_5","provider":"dsh","label":"Team DSH","status":"active","kind":"development"}"#)
        #expect(dsh.providerName == "DeepSeek Harness" && RuntimeInstance.Provider.logo("dsh") == "logo-deepseek")
    }
}
