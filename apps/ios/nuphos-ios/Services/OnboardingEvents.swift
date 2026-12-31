import Foundation

/// How far an account gets between sign-in and its first Bot. Sent through `Analytics`, so
/// "Send usage data", Debug builds and self-hosted servers apply here too.
/// Steps and reasons are fixed lists: no name, face, tool, workspace or error text is sent.
@MainActor
final class OnboardingEvents {
    enum Step: String, CaseIterable {
        case aiConsent = "ai_consent"
        case bots, computer, tools, notifications, claim
        case connectAI = "connect_ai"
        case createBot = "create_bot"
    }

    enum Reason: String, CaseIterable {
        /// The free computer did not appear, or reported an error.
        case noComputer = "no_computer"
        case network
        /// Signed out, or a fresh sign-in or code is needed. `NuphosAPI` reads also report any 403 this way.
        case unauthorized
        /// The server refused the request (any other 4xx).
        case rejected
        /// The server failed (5xx).
        case serverError = "server_error"
        case invalidResponse = "invalid_response"
        case other

        init(_ error: any Error) {
            switch error {
            case is URLError: self = .network
            case is DecodingError, NuphosAPI.Failure.invalidResponse: self = .invalidResponse
            case NuphosAPI.Failure.http(let status, _): self.init(status: status)
            case is NuphosAPI.Failure: self = .unauthorized
            case let conflict as AgentChatAPI.Conflict: self.init(conflict)
            default: self = .other
            }
        }

        /// What `AgentChatAPI` and `WorkspaceAPI` throw for an HTTP error.
        private init(_ conflict: AgentChatAPI.Conflict) {
            switch conflict {
            case .other(_, _, let status): self.init(status: status)
            // The named cases keep no status. On these routes the server sends them as a 4xx:
            // it answered, and refused.
            case .transcriptOutOfSync, .streamNotResumable, .streamConflict, .conversationBusy, .runtimeNotReady,
                 .runtimeLoginRequired, .runtimeDisabled, .runtimeNotFound, .runtimeOffline, .runtimeUnavailable,
                 .runtimeBusy, .conversationNotRunning, .conversationInUseByTeammate:
                self = .rejected
            }
        }

        private init(status: Int) {
            switch status {
            case 401: self = .unauthorized
            case 400..<500: self = .rejected
            case 500...: self = .serverError
            default: self = .other
            }
        }
    }

    private var seen: Set<Step> = []

    /// Once per run: a tour page appears again when the person goes back to it.
    func viewed(_ step: Step) {
        guard seen.insert(step).inserted else { return }
        send("onboarding_step_viewed", step)
    }

    func completed(_ step: Step) { send("onboarding_step_completed", step) }
    func skipped(_ step: Step) { send("onboarding_step_skipped", step) }

    /// Leaving the free computer's screen. While naming the Bot the claim is already completed,
    /// so only the Bot is skipped.
    func left(naming: Bool) { skipped(naming ? .createBot : .claim) }

    func failed(_ step: Step, _ reason: Reason) {
        send("onboarding_step_failed", step, ["reason": reason.rawValue])
    }

    /// The first Bot exists.
    func finished() { Analytics.shared.track("onboarding_completed") }

    private func send(_ event: String, _ step: Step, _ extra: [String: String] = [:]) {
        Analytics.shared.track(event, properties: extra.merging(["step": step.rawValue]) { _, new in new })
    }
}
