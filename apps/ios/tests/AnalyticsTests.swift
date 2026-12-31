import Foundation
import PostHog

// Only the endpoint boundary is replaced; exercise the production wrapper.
@MainActor enum NuphosAPI {
    static let defaultBaseURL = URL(string: "https://api.nuphos.ai")!
    static var baseURL = defaultBaseURL
    /// The cases of the app's own type, which `OnboardingEvents.Reason` reads.
    enum Failure: Error {
        case unauthorized, sessionRequired, invalidResponse, reauthRequired, signInRequired
        case http(Int, message: String?)
        case mfaRequired(token: String)
    }
}

/// The cases of the app's own type: what a Bot or workspace request throws for an HTTP error.
enum AgentChatAPI {
    enum Conflict: Error {
        case transcriptOutOfSync(storedMessageCount: Int?)
        case streamNotResumable, streamConflict, conversationBusy, runtimeNotReady, runtimeLoginRequired
        case runtimeDisabled, runtimeNotFound, runtimeOffline, runtimeBusy
        case runtimeUnavailable(String)
        case conversationNotRunning, conversationInUseByTeammate
        case other(code: String?, message: String, status: Int)
    }
}

/// Every onboarding event once, with a server message no event may carry.
@MainActor func sendOnboarding(_ events: OnboardingEvents) {
    for step in OnboardingEvents.Step.allCases {
        events.viewed(step)
        events.viewed(step)
        events.completed(step)
        events.skipped(step)
        events.failed(step, .init(NuphosAPI.Failure.http(422, message: "Private")))
    }
    events.finished()
}

@main struct AnalyticsTests {
    @MainActor static func main() {
        let analytics = Analytics.shared
        let sdk = PostHogSDK.shared
        let alice = NuphosUser(id: "alice", email: "private@example.com", name: "Private", username: "private", avatarURL: "")
        let bob = NuphosUser(id: "bob", email: "", name: "", username: "", avatarURL: "")
        Analytics.defaults.removeObject(forKey: Analytics.sendUsageDataKey)
        defer { Analytics.defaults.removeObject(forKey: Analytics.sendUsageDataKey) }
        precondition(analytics.sendUsageData, "Usage data is on until the person turns it off")
        analytics.setActive(true)
        analytics.screen("agent")
        analytics.track("agent_message_sent")
        precondition(sdk.configs.isEmpty && sdk.events.isEmpty, "No anonymous or unvalidated-session events")

        NuphosAPI.baseURL = URL(string: "https://self-hosted.example.com")!
        analytics.identify(alice)
        analytics.screen("agent")
        precondition(sdk.configs.isEmpty && sdk.events.isEmpty, "Self-hosted must never start Cloud telemetry")
        NuphosAPI.baseURL = NuphosAPI.defaultBaseURL
        Analytics.defaults.set(false, forKey: Analytics.sendUsageDataKey)
        analytics.identify(alice)
        analytics.screen("agent")
        analytics.track("login")
        sendOnboarding(OnboardingEvents())
        precondition(sdk.configs.isEmpty && sdk.events.isEmpty, "Usage data off never starts Cloud telemetry")
        Analytics.defaults.removeObject(forKey: Analytics.sendUsageDataKey)
        analytics.identify(alice)
        #if DEBUG
        analytics.screen("agent")
        analytics.track("login")
        sendOnboarding(OnboardingEvents())
        precondition(sdk.configs.isEmpty && sdk.events.isEmpty, "Debug builds must stay offline")
        print("Analytics Debug isolation passed")
        #else
        precondition(sdk.configs.count == 1)
        let config = sdk.configs[0]
        precondition(!config.captureApplicationLifecycleEvents && !config.captureScreenViews && !config.enableSwizzling)
        precondition(!config.preloadFeatureFlags)
        precondition(sdk.events.map(\.name) == ["app_active"] && sdk.events.last?.user == "alice", "Identify before foreground event")
        analytics.identify(alice)
        analytics.setActive(true)
        precondition(sdk.events.count == 1, "Duplicate auth/scene notifications do not inflate activity")
        analytics.screen("agent", teamID: "team-a")
        analytics.screen("agent", teamID: "team-a")
        precondition(sdk.events.count == 2 && sdk.events.last?.name == "$screen")
        precondition(sdk.events.last?.properties["team_id"] as? String == "team-a")
        analytics.setActive(false)
        analytics.screen("chat", teamID: "team-b")
        precondition(sdk.events.count == 2, "No screenviews in background")
        analytics.setActive(true)
        precondition(sdk.events.suffix(2).map(\.name) == ["app_active", "$screen"], "Return emits a fresh screen for cross-day DAU")
        precondition(sdk.events.last?.properties["team_id"] as? String == "team-b")
        // SwiftUI navigation is checked separately on the simulator. Once its
        // root-content onAppear restores the list, neither foregrounding nor
        // reopening a chat in the same team may retain/deduplicate the old chat.
        for page in ["agent", "inbox"] {
            analytics.screen(page, teamID: "team-b")
            analytics.screen("chat", teamID: "team-b")
            analytics.screen(page, teamID: "team-b")
            analytics.setActive(false)
            analytics.setActive(true)
            precondition(sdk.events.last?.properties["$screen_name"] as? String == page)
            let count = sdk.events.count
            analytics.screen("chat", teamID: "team-b")
            precondition(sdk.events.count == count + 1)
            precondition(sdk.events.last?.properties["$screen_name"] as? String == "chat")
        }
        analytics.track("agent_plan_approved", teamID: "team-a", properties: ["plan_id": "plan-1"])
        precondition(sdk.events.last?.properties["team_id"] as? String == "team-a", "Delayed operations retain their own team")
        precondition(sdk.events.last?.properties["client"] as? String == "nuphos-ios")
        precondition(sdk.events.allSatisfy { $0.properties["email"] == nil && $0.properties["name"] == nil })
        testOnboarding(sdk)
        analytics.reset()
        let signedOutCount = sdk.events.count
        analytics.track("agent_message_sent", teamID: "team-a")
        analytics.screen("chat", teamID: "team-a")
        sendOnboarding(OnboardingEvents())
        precondition(sdk.events.count == signedOutCount, "No post-logout attribution to old user")
        analytics.identify(bob)
        precondition(sdk.events.count == signedOutCount + 1 && sdk.events.last?.user == "bob")
        precondition(sdk.events.last?.properties["team_id"] == nil, "Old screen/team cleared on logout")
        analytics.identify(alice)
        precondition(sdk.events.last?.user == "alice" && sdk.resets >= 3, "Direct account switches reset identity")
        NuphosAPI.baseURL = URL(string: "https://self-hosted.example.com")!
        let cloudCount = sdk.events.count
        analytics.track("login")
        analytics.setActive(false)
        analytics.setActive(true)
        precondition(sdk.events.count == cloudCount, "Endpoint changes gate every capture")
        NuphosAPI.baseURL = NuphosAPI.defaultBaseURL
        analytics.identify(alice)
        let onCount = sdk.events.count
        let onResets = sdk.resets
        analytics.setSendUsageData(false, user: alice)
        precondition(sdk.resets == onResets + 1, "Turning usage data off drops the identity")
        precondition(sdk.closes == 1, "Turning usage data off stops the queue")
        precondition(Analytics.defaults.object(forKey: Analytics.sendUsageDataKey) as? Bool == false, "The choice is saved")
        analytics.track("agent_message_sent", teamID: "team-a")
        analytics.screen("inbox", teamID: "team-a")
        sendOnboarding(OnboardingEvents())
        let flushes = sdk.flushes
        analytics.setActive(false)
        analytics.setActive(true)
        analytics.identify(bob)
        precondition(sdk.flushes == flushes, "Nothing is uploaded while usage data is off")
        precondition(sdk.events.count == onCount, "Turning usage data off stops every capture at once")
        analytics.setSendUsageData(true, user: nil)
        precondition(sdk.events.count == onCount, "Turning it on before sign-in sends nothing")
        analytics.setSendUsageData(true, user: alice)
        precondition(sdk.events.count == onCount + 1 && sdk.events.last?.name == "app_active", "Turning it on resumes")
        precondition(sdk.events.last?.user == "alice" && sdk.events.last?.properties["team_id"] == nil, "Resumes for the signed-in account, no old screen")
        precondition(sdk.configs.count == 2, "Resuming sets the closed SDK up again")
        print("Analytics identity, foreground, screen, team, endpoint and usage data setting tests passed")
        #endif
    }

    /// Onboarding steps: one view per run, fixed steps and reasons, nothing the person typed or picked.
    @MainActor static func testOnboarding(_ sdk: PostHogSDK) {
        let start = sdk.events.count
        let events = OnboardingEvents()
        sendOnboarding(events)
        let sent = Array(sdk.events.dropFirst(start))
        let steps = ["ai_consent", "bots", "computer", "tools", "notifications", "claim", "connect_ai", "create_bot"]
        let perStep = ["onboarding_step_viewed", "onboarding_step_completed", "onboarding_step_skipped", "onboarding_step_failed"]
        precondition(sent.map(\.name) == steps.flatMap { _ in perStep } + ["onboarding_completed"], "One view per step, in order")
        precondition(sent.dropLast().map { $0.properties["step"] as? String } == steps.flatMap { step in perStep.map { _ in step } })
        for event in sent {
            let own = Set(event.properties.keys).subtracting(["platform", "client"])
            switch event.name {
            case "onboarding_completed": precondition(own.isEmpty, "Completion carries nothing else")
            case "onboarding_step_failed":
                precondition(own == ["step", "reason"] && event.properties["reason"] as? String == "rejected", "A reason, not the message")
            default: precondition(own == ["step"], "Only the step")
            }
        }
        OnboardingEvents().viewed(.bots)
        precondition(sdk.events.last?.name == "onboarding_step_viewed", "A new run counts its views again")

        // Before naming the Bot, leaving skips the claim. After it, only the Bot: the claim is completed.
        for (naming, step) in [(false, "claim"), (true, "create_bot")] {
            let before = sdk.events.count
            events.left(naming: naming)
            precondition(sdk.events.count == before + 1 && sdk.events.last?.name == "onboarding_step_skipped", "Leaving is one skip")
            precondition(sdk.events.last?.properties["step"] as? String == step, "Leaving skips \(step)")
        }

        let unreadable = DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Private"))
        func conflict(_ status: Int) -> any Error { AgentChatAPI.Conflict.other(code: "private", message: "Private", status: status) }
        let reasons: [(any Error, String)] = [
            (URLError(.notConnectedToInternet), "network"), (URLError(.timedOut), "network"),
            (NuphosAPI.Failure.unauthorized, "unauthorized"), (NuphosAPI.Failure.http(401, message: nil), "unauthorized"),
            (NuphosAPI.Failure.reauthRequired, "unauthorized"), (NuphosAPI.Failure.mfaRequired(token: "Private"), "unauthorized"),
            (NuphosAPI.Failure.http(400, message: nil), "rejected"), (NuphosAPI.Failure.http(499, message: nil), "rejected"),
            (NuphosAPI.Failure.http(500, message: nil), "server_error"), (NuphosAPI.Failure.http(503, message: nil), "server_error"),
            (NuphosAPI.Failure.http(302, message: nil), "other"),
            (conflict(400), "rejected"), (conflict(403), "rejected"), (conflict(409), "rejected"), (conflict(429), "rejected"),
            (conflict(500), "server_error"), (conflict(503), "server_error"), (conflict(302), "other"),
            (AgentChatAPI.Conflict.runtimeOffline, "rejected"), (AgentChatAPI.Conflict.runtimeUnavailable("Private"), "rejected"),
            (NuphosAPI.Failure.invalidResponse, "invalid_response"), (unreadable, "invalid_response"),
            (CancellationError(), "other"),
        ]
        for (error, reason) in reasons {
            precondition(OnboardingEvents.Reason(error).rawValue == reason, "\(reason) for \(error)")
        }
        print("Onboarding events tests passed")
    }
}
