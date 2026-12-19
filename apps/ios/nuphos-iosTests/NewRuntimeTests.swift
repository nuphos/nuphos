import Foundation
import Testing
@testable import nuphos_ios

/// Adding a runtime to a computer follows Desktop's rules, not a second set:
/// who may add (`canAdd`, a running computer), which providers in which order
/// (`LOCAL_AGENT_PROVIDERS`), what a provider does (`newAgentAction`) and the name a
/// new runtime starts with (`defaultAgentName`).
enum NewRuntimeTests {
    @Test static func run() {
        offersTheSameProvidersInTheSameOrder()
        listsANewBoxsRuntimesInAFixedOrder()
        anyoneItIsSharedWithMayAddToARunningComputer()
        signsInASignedOutRuntimeInsteadOfAddingASecond()
        namesANewRuntimePastTheOnesAlreadyThere()
        aBoxThatBringsItsRuntimeIsStarting()
        aComputerSharedWithUseOrManageIsUsable()
        print("New runtime passed")
    }

    private static func offersTheSameProvidersInTheSameOrder() {
        #expect(NewRuntime.providers.map(\.rawValue) == [
            "claude-code", "codex", "grok", "antigravity", "opencode", "dsh", "hermes", "pi", "cursor", "codebuddy", "minimax",
        ], "The New runtime menu must offer Desktop's LOCAL_AGENT_PROVIDERS in Desktop's order")
        // Every one of them has a name and a mark, so no menu item reads "Unknown runtime".
        for provider in NewRuntime.providers {
            let name = RuntimeInstance.Provider.name(provider.rawValue)
            #expect(name != "Unknown runtime" && name != "Runtime", "\(provider.rawValue) has no name")
            #expect(RuntimeInstance.Provider.logo(provider.rawValue) != nil, "\(provider.rawValue) has no mark")
        }
        #expect(NewRuntime.previews == [.dsh, .pi, .cursor, .codebuddy, .minimax])
    }

    private static func anyoneItIsSharedWithMayAddToARunningComputer() {
        // A computer of one's own: its host being connected is the whole of "running".
        #expect(device(access: "owner", online: true).canAddRuntime)
        // #7535: `use` and `manage` are one level, so both add, as on Desktop.
        #expect(device(access: "manage", online: true).canAddRuntime)
        #expect(device(access: "use", online: true).canAddRuntime, "Use access must add runtimes, as on Desktop")
        #expect(!device(access: "owner", online: false).canAddRuntime, "An offline computer takes no runtime")
        #expect(!device(access: "use", online: false).canAddRuntime, "An offline computer takes no runtime")
        // An older backend names no access level; Desktop reads that as usable.
        #expect(device(access: nil, online: true).canAddRuntime)
        #expect(!device(access: nil, online: nil).canAddRuntime)
        // A Box: running and connected, and nothing else.
        #expect(device(access: "owner", online: true, box: "running").canAddRuntime)
        for state in ["creating", "connecting", "paused", "stopped", "error"] {
            #expect(!device(access: "owner", online: true, box: state).canAddRuntime, "A \(state) Box takes no runtime")
        }
        // Desktop's hostOffline: a running Box whose host is away.
        #expect(!device(access: "owner", online: false, box: "running").canAddRuntime)
    }

    private static func signsInASignedOutRuntimeInsteadOfAddingASecond() {
        #expect(NewRuntime.action([], .opencode) == .create)
        #expect(NewRuntime.action([signedIn(.claudeCode, "a")], .opencode) == .create)
        // A lapsed sign-in must never turn into a second runtime.
        #expect(NewRuntime.action([signedOut(.codex, "b")], .codex) == .signIn("b"))
        #expect(NewRuntime.action([signedIn(.codex, "c")], .codex) == .create)
        // A computer whose report cannot tell is not signed in either.
        #expect(NewRuntime.action([unknown(.grok, "d")], .grok) == .signIn("d"))
        // Each Antigravity has a home and an account of its own, so one already signed in
        // leaves room for another, as with every other provider.
        #expect(NewRuntime.action([], .antigravity) == .create, "A computer without Antigravity cannot add it")
        #expect(NewRuntime.action([signedIn(.antigravity, "e")], .antigravity) == .create,
                     "A computer with a signed-in Antigravity cannot add a second one")
        #expect(NewRuntime.action([signedOut(.antigravity, "f")], .antigravity) == .signIn("f"))
    }

    private static func namesANewRuntimePastTheOnesAlreadyThere() {
        #expect(box([]).defaultRuntimeName(.opencode) == "OpenCode")
        #expect(box([named(.opencode, "g", "OpenCode")]).defaultRuntimeName(.opencode) == "OpenCode 2")
        #expect(box([named(.opencode, "g", "OpenCode"), named(.opencode, "h", "OpenCode 2")])
            .defaultRuntimeName(.opencode) == "OpenCode 3")
        // A runtime goes by its provider's name while it has none of its own.
        #expect(box([signedIn(.opencode, "i")]).defaultRuntimeName(.opencode) == "OpenCode 2")
        // Another provider's runtime never pushes the number along.
        #expect(box([signedIn(.codex, "j")]).defaultRuntimeName(.opencode) == "OpenCode")
        let taken = box([named(.opencode, "k", "Spare")])
        #expect(taken.nameTaken("spare") && taken.nameTaken("  Spare  ") && !taken.nameTaken("Spare 2"))
    }

    /// Home says a Box that brings its runtime by itself is getting ready, rather than asking for a
    /// computer. A host goes online before its runtime is listed (#4839), so a running Box with its
    /// host up counts; one whose host is down never lists a runtime by itself, so it does not.
    private static func aComputerSharedWithUseOrManageIsUsable() {
        // #7625: onboarding picks a computer by `usable`. A share made after #7535 answers `use`,
        // one from before it may still answer `manage`, and both mean the same level.
        #expect(device(access: "owner", online: true).usable)
        #expect(device(access: "manage", online: true).usable)
        #expect(device(access: "use", online: true).usable, "A computer shared after #7535 must count")
        #expect(device(access: "use", online: true, box: "running").usable)
        // An older backend that names no access level counts as none, as onboarding read it before.
        #expect(!device(access: nil, online: true).usable)
    }

    private static func aBoxThatBringsItsRuntimeIsStarting() {
        for state in ["creating", "connecting"] {
            for online in [true, false, nil] as [Bool?] {
                #expect(device(access: "owner", online: online, box: state).isStarting, "A \(state) Box is starting")
            }
        }
        #expect(device(access: "owner", online: true, box: "running").isStarting, "A running Box whose host is up is starting")
        #expect(!device(access: "owner", online: false, box: "running").isStarting, "A running Box whose host is down is not starting")
        #expect(!device(access: "owner", online: nil, box: "running").isStarting, "A running Box nobody saw online is not starting")
        for state in ["paused", "error"] {
            #expect(!device(access: "owner", online: false, box: state).isStarting, "A \(state) Box is not starting")
        }
        #expect(!device(access: "owner", online: true).isStarting, "A computer is never starting")
    }

    // MARK: - Fixtures

    private static func device(access: String?, online: Bool?, box state: String? = nil) -> AgentDevice {
        let boxJSON = state.map { #","box":{"state":"\#($0)"}"# } ?? ""
        let accessJSON = access.map { #""access":"\#($0)","# } ?? ""
        let onlineJSON = online.map { #""online":\#($0 ? "true" : "false"),"# } ?? ""
        return try! JSONDecoder().decode(AgentDevice.self, from: Data(
            #"{"deviceId":"mac","label":"Mac mini",\#(accessJSON)\#(onlineJSON)"metricsStatus":"offline","metrics":null\#(boxJSON)}"#.utf8))
    }

    private static func listsANewBoxsRuntimesInAFixedOrder() {
        let first = [signedOut(.grok, "g"), signedOut(.pi, "p")]
        let later = first + [signedOut(.opencode, "o"), signedOut(.claudeCode, "c")]
        #expect(NewRuntime.ordered(first).map(\.id) == ["g", "p"])
        #expect(NewRuntime.ordered(later).map(\.id) == ["c", "g", "o", "p"],
                     "Runtimes take Desktop's LOCAL_AGENT_PROVIDERS slots, whatever order they join in")
        #expect(NewRuntime.ordered(later.reversed()).map(\.id) == ["c", "g", "o", "p"])
    }

    private static func box(_ agents: [RuntimeInstance]) -> SelectorBox {
        .init(id: "device:mac", label: "Mac mini", device: device(access: "owner", online: true), agents: agents)
    }

    private static func runtime(_ provider: RuntimeInstance.Provider, _ id: String, signedIn: String, label: String? = nil) -> RuntimeInstance {
        let agentLabel = label.map { #""agentLabel":"\#($0)","# } ?? ""
        return try! JSONDecoder().decode(RuntimeInstance.self, from: Data(
            #"{"id":"\#(id)","provider":"\#(provider.rawValue)","label":"on Mac mini","status":"active","kind":"local","local":{"ownerUserId":"u1","deviceId":"mac","deviceLabel":"Mac mini",\#(agentLabel)"signedIn":\#(signedIn)}}"#.utf8))
    }

    private static func signedIn(_ provider: RuntimeInstance.Provider, _ id: String) -> RuntimeInstance {
        runtime(provider, id, signedIn: "true")
    }

    private static func signedOut(_ provider: RuntimeInstance.Provider, _ id: String) -> RuntimeInstance {
        runtime(provider, id, signedIn: "false")
    }

    private static func unknown(_ provider: RuntimeInstance.Provider, _ id: String) -> RuntimeInstance {
        runtime(provider, id, signedIn: "null")
    }

    private static func named(_ provider: RuntimeInstance.Provider, _ id: String, _ label: String) -> RuntimeInstance {
        runtime(provider, id, signedIn: "true", label: label)
    }
}
