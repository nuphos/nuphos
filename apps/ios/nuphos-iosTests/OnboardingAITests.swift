import Foundation
import Testing
@testable import nuphos_ios

private func check(_ condition: Bool, _ message: String) {
    if !condition { Issue.record(Comment(rawValue: message)) }
}

private func runtime(_ provider: RuntimeInstance.Provider, on deviceId: String, signedIn: Bool?,
                     status: RuntimeInstance.Status = .active) -> RuntimeInstance {
    RuntimeInstance(
        id: "local_u_\(deviceId)_\(provider.rawValue)", provider: provider, label: provider.rawValue, status: status,
        kind: "local", local: .init(ownerUserId: "u", deviceId: deviceId, deviceLabel: deviceId, signedIn: signedIn))
}

/// The onboarding step that connects an AI subscription (#7651).
enum OnboardingAITests {
    @Test static func run() {
        let names = OnboardingAI.providers.map(\.rawValue)
        check(names == ["claude-code", "codex", "grok", "codebuddy"],
              "The step lists the providers whose sign-in works from the phone, got \(names)")
        check(OnboardingAI.connectedProviders([runtime(.hermes, on: "b", signedIn: true)], deviceId: "b").isEmpty,
              "A provider the step does not list is not marked connected")

        check(OnboardingAI.bottomAction(connectedCount: 0) == .connectLater, "With nothing connected the button puts connecting off")
        check(OnboardingAI.bottomAction(connectedCount: 1) == .continue, "With one connected the button goes on")
        check(OnboardingAI.bottomAction(connectedCount: 3) == .continue, "With several connected the button goes on")

        let box = "box-1"
        check(OnboardingAI.connected([], deviceId: box) == nil, "A computer with no runtime has nothing connected")
        check(OnboardingAI.connected([runtime(.opencode, on: box, signedIn: true)], deviceId: box) == nil,
              "OpenCode on the free quota does not count as a connected subscription")
        check(OnboardingAI.connected([runtime(.codex, on: box, signedIn: false)], deviceId: box) == nil,
              "A signed-out runtime is not connected")
        check(OnboardingAI.connected([runtime(.codex, on: box, signedIn: nil)], deviceId: box) == nil,
              "A runtime whose sign-in is unknown is not connected")
        check(OnboardingAI.connected([runtime(.codex, on: "other", signedIn: true)], deviceId: box) == nil,
              "A runtime on another computer is not this Box's")
        check(OnboardingAI.connected([runtime(.codex, on: box, signedIn: true, status: .disabled)], deviceId: box) == nil,
              "A disabled runtime is not connected")
        let signedIn = runtime(.claudeCode, on: box, signedIn: true)
        let found = OnboardingAI.connected([runtime(.opencode, on: box, signedIn: true), signedIn], deviceId: box)
        check(found?.id == signedIn.id, "A signed-in runtime of a listed provider is found, past OpenCode")

        let marks = OnboardingAI.connectedProviders([
            runtime(.codex, on: box, signedIn: true), runtime(.claudeCode, on: "other", signedIn: true),
            runtime(.grok, on: box, signedIn: false), runtime(.opencode, on: box, signedIn: true),
        ], deviceId: box)
        check(marks == [.codex], "Only a listed provider signed in on this computer is marked connected")

        let done = runtime(.codex, on: box, signedIn: false)
        check(OnboardingAI.connectedAfterDone(done, reloaded: []).id == done.id,
              "A failed reload after Done still continues with the runtime that signed in")
        check(OnboardingAI.connectedAfterDone(done, reloaded: [runtime(.codex, on: box, signedIn: false)]).id == done.id,
              "A stale reload that reads signed out after Done still continues")
        check(OnboardingAI.connectedAfterDone(done, reloaded: [runtime(.codex, on: box, signedIn: true)]).local?.signedIn == true,
              "A fresh reload is preferred")
        check(OnboardingAI.needsDeviceCodeGuide(.codex), "ChatGPT gets the device code guide")
        check(!OnboardingAI.needsDeviceCodeGuide(.claudeCode), "Claude Code has no device code guide")
    }
}
