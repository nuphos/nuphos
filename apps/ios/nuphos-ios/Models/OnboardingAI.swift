import Foundation
import Observation

/// The "Connect an AI subscription" step of the mobile onboarding (#7651): which providers it lists,
/// and what counts as already connected on the new cloud computer (Box).
enum OnboardingAI {
    /// The providers whose sign-in works end to end from the phone, in the order the step lists them. The
    /// others (DeepSeek Harness, Hermes, Pi, Cursor, MiniMax) sign in from the desktop app for now.
    static let providers: [RuntimeInstance.Provider] = [.claudeCode, .codex, .grok, .antigravity, .codebuddy]

    /// A runtime on this computer that is signed in with the person's own account already. OpenCode is
    /// not listed: the Box ships with it ready on Nuphos' free quota, so it says nothing about a subscription.
    static func connected(_ runtimes: [RuntimeInstance], deviceId: String) -> RuntimeInstance? {
        runtimes.first { isConnected($0, deviceId: deviceId) }
    }

    /// The computer's own OpenCode, which someone without a subscription starts on (#8508).
    static func free(_ runtimes: [RuntimeInstance], deviceId: String) -> RuntimeInstance? {
        runtimes.first { $0.provider == .opencode && $0.local?.deviceId == deviceId && $0.isSelectable }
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

/// What the onboarding has done so far, kept above the tour page. A tour page is rebuilt every time it
/// shows again (`Replay`), so going to the connect-AI page and back would otherwise lose the claim.
@MainActor @Observable
final class OnboardingProgress {
    var ready = false
    var team: Team?
    var teamId: String?
    /// The runtime the first Bot uses: the Box's OpenCode, or the one the person signed in.
    var runtime: RuntimeInstance?
    var face = ""
    /// The faces the workspace can pick; nil until it is known, or with no account.
    var pickable: Set<String>?
    var connectingAI = false
    var aiConnected = false
    var naming = false
}
