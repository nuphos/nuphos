import Foundation

/// How far an account gets between sign-in and its first Bot. Sent through `Analytics`, so
/// "Send usage data", Debug builds and self-hosted servers apply here too.
/// Steps and reasons are fixed lists: no name, face, tool, workspace or error text is sent.
@MainActor
final class OnboardingEvents {
    enum Step: String, CaseIterable {
        case aiConsent = "ai_consent"
        case bots, computer, tools, notifications, claim
        case createBot = "create_bot"
    }

    enum Reason: String, CaseIterable {
        /// The free computer did not appear, or reported an error.
        case noComputer = "no_computer"
        case network
        case unauthorized
        /// The server refused the request (4xx).
        case rejected
        /// The server failed (5xx).
        case serverError = "server_error"
        case invalidResponse = "invalid_response"
        case other

        init(_ error: any Error) {
            switch error {
            case is URLError: self = .network
            case is DecodingError, NuphosAPI.Failure.invalidResponse: self = .invalidResponse
            case NuphosAPI.Failure.http(401, _): self = .unauthorized
            case NuphosAPI.Failure.http(400..<500, _): self = .rejected
            case NuphosAPI.Failure.http(500..., _): self = .serverError
            case NuphosAPI.Failure.http: self = .other
            case is NuphosAPI.Failure: self = .unauthorized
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

    func failed(_ step: Step, _ reason: Reason) {
        send("onboarding_step_failed", step, ["reason": reason.rawValue])
    }

    /// The first Bot exists.
    func finished() { Analytics.shared.track("onboarding_completed") }

    private func send(_ event: String, _ step: Step, _ extra: [String: String] = [:]) {
        Analytics.shared.track(event, properties: extra.merging(["step": step.rawValue]) { _, new in new })
    }
}
