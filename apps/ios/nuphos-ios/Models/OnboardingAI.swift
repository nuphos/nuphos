import Foundation

/// The "Connect an AI subscription" step of the mobile onboarding (#7651): which providers it lists,
/// and what counts as already connected on the new cloud computer (Box).
enum OnboardingAI {
    /// Every provider whose sign-in the phone can render, in the order the step lists them.
    static let allProviders: [RuntimeInstance.Provider] = [
        .claudeCode, .codex, .grok, .antigravity, .dsh, .hermes, .pi, .cursor, .codebuddy, .minimax,
    ]

    /// Providers kept off the list until their sign-in works end to end from the phone: Antigravity waits
    /// on the backend fix in #7669, the others hung or signed in without a Bot that could run. Their
    /// screens and strings stay in the app. To list one again, delete it from this set.
    static let hiddenForNow: Set<RuntimeInstance.Provider> = [.antigravity, .dsh, .hermes, .pi, .cursor, .minimax]

    /// The providers the step lists.
    static let providers: [RuntimeInstance.Provider] = allProviders.filter { !hiddenForNow.contains($0) }

    /// A runtime on this computer that is signed in with the person's own account already. OpenCode is
    /// not listed: the Box ships with it ready on Nuphos' free quota, so it says nothing about a subscription.
    static func connected(_ runtimes: [RuntimeInstance], deviceId: String) -> RuntimeInstance? {
        runtimes.first { isConnected($0, deviceId: deviceId) }
    }

    /// The providers already signed in on this computer, for the \"Connected\" mark on the list's rows.
    /// Another computer's sign-in does not count: each computer signs in on its own.
    static func connectedProviders(_ runtimes: [RuntimeInstance], deviceId: String) -> Set<RuntimeInstance.Provider> {
        Set(runtimes.filter { isConnected($0, deviceId: deviceId) }.map(\.provider))
    }

    private static func isConnected(_ runtime: RuntimeInstance, deviceId: String) -> Bool {
        providers.contains(runtime.provider) && runtime.local?.deviceId == deviceId
            && runtime.local?.signedIn == true && runtime.status == .active
    }

    /// The runtime to continue with after a sign-in's Done. Done is trusted, so a reload that failed (nothing
    /// listed) or is stale (the runtime still reads signed out) keeps the runtime the sign-in reported.
    static func connectedAfterDone(_ done: RuntimeInstance, reloaded: [RuntimeInstance]) -> RuntimeInstance {
        if let fresh = reloaded.first(where: { $0.id == done.id }), fresh.local?.signedIn == true { return fresh }
        return done
    }

    /// ChatGPT signs Codex in with a device code, which a ChatGPT account must switch on first.
    static func needsDeviceCodeGuide(_ provider: RuntimeInstance.Provider) -> Bool { provider == .codex }
}
