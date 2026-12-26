import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

private func box(_ deviceId: String, label: String, state: String?) -> AgentDevice {
    AgentDevice(deviceId: deviceId, label: label, access: nil, box: state.map { AgentDevice.Box(state: $0) },
                metricsStatus: nil, metrics: nil)
}

private func openCode(on deviceId: String, id: String? = nil, signedIn: Bool? = true,
                      status: RuntimeInstance.Status = .active, provider: RuntimeInstance.Provider = .opencode) -> RuntimeInstance {
    RuntimeInstance(
        id: id ?? "local_u_\(deviceId)_\(provider.rawValue)", provider: provider, label: "OpenCode", status: status, kind: "local",
        local: .init(ownerUserId: "u", deviceId: deviceId, deviceLabel: deviceId, signedIn: signedIn))
}

private func describe(_ step: FreeComputerClaim.Step) -> String {
    switch step {
    case .ready(let runtime): "ready(\(runtime.id))"
    case .wait: "wait"
    case .failed: "failed"
    }
}

private func expect(_ step: FreeComputerClaim.Step, _ wanted: String, _ what: String) {
    check(describe(step) == wanted, "\(what): wanted \(wanted), got \(describe(step))")
}

/// The cloud tour's claim screen (#4780): one read of the new workspace's computers decides
/// whether the free computer is ready, still coming, or did not start.
enum FreeComputerClaimTests {
    @Test static func run() {
        let limit = FreeComputerClaim.noComputerLimit
        check(FreeComputerClaim.label == "Computer 1", "The free computer is the Box named \"Computer 1\"")
        check(limit == 180, "The no-computer limit is three minutes, got \(limit) s")
        check(FreeComputerClaim.slowAfter == 60, "A computer is called slow after a minute, got \(FreeComputerClaim.slowAfter) s")
        check(FreeComputerClaim.slowAfter < limit, "Continue is offered before the no-computer limit gives up")

        // Waits on "Computer 1" while it starts, even when another Box's OpenCode is ready.
        let other = box("d-other", label: "Work Mac", state: "running")
        let starting = box("d-free", label: "Computer 1", state: "creating")
        expect(FreeComputerClaim.step(devices: [other, starting], runtimes: [openCode(on: "d-other")], elapsed: 5),
               "wait", "Another computer's runtime is taken while Computer 1 starts")
        expect(FreeComputerClaim.step(devices: [other, starting], runtimes: [openCode(on: "d-other")], elapsed: limit + 60),
               "wait", "A Computer 1 still starting gives up at the no-computer limit")
        // ... and takes Computer 1's own OpenCode once it can be selected, whatever order they are listed in.
        let running = box("d-free", label: "Computer 1", state: "running")
        expect(FreeComputerClaim.step(devices: [other, running],
                                      runtimes: [openCode(on: "d-other"), openCode(on: "d-free", id: "free-oc")], elapsed: 30),
               "ready(free-oc)", "Computer 1's OpenCode is not the one claimed")

        // Computer 1's runtime must be OpenCode, active and signed in.
        for (runtime, what) in [
            (openCode(on: "d-free", provider: .claudeCode), "a Claude Code runtime"),
            (openCode(on: "d-free", status: .disabled), "a disabled OpenCode"),
            (openCode(on: "d-free", signedIn: false), "a signed-out OpenCode"),
        ] {
            expect(FreeComputerClaim.step(devices: [running], runtimes: [runtime], elapsed: 30), "wait", "Claims \(what)")
        }
        // A signed-in state the computer cannot tell does not hold it back.
        expect(FreeComputerClaim.step(devices: [running], runtimes: [openCode(on: "d-free", id: "oc", signedIn: nil)], elapsed: 30),
               "ready(oc)", "An OpenCode with unknown sign-in is not claimed")

        // Computer 1 in error fails at once, even with another computer ready and well before the limit.
        let broken = box("d-free", label: "Computer 1", state: "error")
        expect(FreeComputerClaim.step(devices: [other, broken],
                                      runtimes: [openCode(on: "d-other"), openCode(on: "d-free")], elapsed: 1),
               "failed", "Computer 1 in error does not fail the claim")

        // Without Computer 1 listed, the first Box with a selectable OpenCode is claimed.
        let renamed = box("d-renamed", label: "My Box", state: "running")
        expect(FreeComputerClaim.step(devices: [box("d-error", label: "Old", state: "error"), renamed],
                                      runtimes: [openCode(on: "d-error", id: "err-oc"), openCode(on: "d-renamed", id: "renamed-oc")],
                                      elapsed: 10),
               "ready(renamed-oc)", "A Box without Computer 1's name, or one in error, is claimed wrongly")

        // Every computer in error fails; one still starting keeps waiting.
        let errors = [box("d1", label: "Old 1", state: "error"), box("d2", label: "Old 2", state: "error")]
        expect(FreeComputerClaim.step(devices: errors, runtimes: [], elapsed: 1), "failed", "Every Box in error does not fail")
        expect(FreeComputerClaim.step(devices: errors + [box("d3", label: "New", state: "connecting")], runtimes: [], elapsed: limit + 1),
               "wait", "A Box still starting beside ones in error does not wait")

        // No Box at all: wait until the limit, then fail. A computer without a Box is not one.
        let mac = box("d-mac", label: "Mac", state: nil)
        expect(FreeComputerClaim.step(devices: [], runtimes: [], elapsed: 0), "wait", "No Box fails at once")
        expect(FreeComputerClaim.step(devices: [mac], runtimes: [openCode(on: "d-mac")], elapsed: limit - 1),
               "wait", "No Box fails before the limit, or a computer without a Box is claimed")
        expect(FreeComputerClaim.step(devices: [], runtimes: [], elapsed: limit), "failed", "No Box does not fail at the limit")
        expect(FreeComputerClaim.step(devices: [mac], runtimes: [openCode(on: "d-mac")], elapsed: limit + 30),
               "failed", "No Box does not fail after the limit")

        // A way out: before the claim, and again whenever the computer or the first Bot fails.
        check(FreeComputerClaim.canSkip(claimed: false, claimFailed: false, createFailed: false),
              "The free computer cannot be skipped before it is claimed")
        check(!FreeComputerClaim.canSkip(claimed: true, claimFailed: false, createFailed: false),
              "Skip stays while the claim or the Bot's creation is under way")
        check(FreeComputerClaim.canSkip(claimed: true, claimFailed: true, createFailed: false),
              "A computer that did not start leaves no way out")
        check(FreeComputerClaim.canSkip(claimed: true, claimFailed: false, createFailed: true),
              "A first Bot that could not be created leaves no way out")
        print("Free computer claim passed")
    }
}
