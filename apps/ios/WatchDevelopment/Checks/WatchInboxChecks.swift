import Foundation

@MainActor
private final class FakeInbox: InboxAPI {
    var request: AgentConversation.InputRequest? = .init(
        id: "r", category: "preference", question: "Where?", options: ["Here", "**There**"], askedAt: nil)
    var plan = PlanBrief(status: "proposed", ready: true, text: "Review this plan")
    var consent = 0
    var writes: [String] = []
    var body: [String: Any] = [:]
    var duringConsent: (() async throws -> Void)?

    func inboxRows(valid: () -> Bool) async throws -> [AgentConversation] {
        var row = try JSONDecoder().decode(AgentConversation.self, from: Data(
            #"{"sessionId":"s","title":"Bot","isOwner":true}"#.utf8))
        row.inputRequests = request.map { [$0] } ?? []
        return [row]
    }

    func checkConsent() async throws {
        consent += 1
        try await duringConsent?()
    }

    func answerInbox(session: String, request: String, body: [String: Any]) async throws {
        precondition(session == "s" && request == "r")
        writes.append("answer")
        self.body = body
    }

    func resolveInbox(session: String, request: String) async throws { writes.append("dismiss") }
    func snoozeInbox(session: String, request: String, until: Date) async throws { writes.append("snooze") }
    func planBrief(_ id: String) async throws -> PlanBrief { plan }
    func decidePlan(_ id: String, approve: Bool) async throws {
        precondition(id == "p")
        writes.append(approve ? "approve" : "reject")
    }
}

@main
@MainActor
struct WatchInboxChecks {
    static func main() async throws {
        let hub = InboxHub()
        let api = FakeInbox()
        let original = api.request
        func offer() async throws -> InboxItem {
            let snapshot = try await hub.snapshot(api: api, valid: { true })
            precondition(snapshot.items.count == 1)
            return snapshot.items[0]
        }
        func send(_ item: InboxItem, _ act: InboxAct) async throws {
            let id = try await hub.act(item.id, check: item.check, act: act, api: api, valid: { true })
            precondition(id == item.id)
        }
        func refuse(_ item: InboxItem, _ act: InboxAct, _ expected: LiveProblem = .outdated) async throws {
            let before = api.writes
            do {
                try await send(item, act)
                fatalError("Unexpected acceptance")
            } catch let error as LiveProblem {
                precondition(error == expected && api.writes == before)
            }
        }
        func verifyBody(_ expected: [String: Any]) throws {
            let actual = try JSONSerialization.data(withJSONObject: api.body, options: [.sortedKeys])
            let wanted = try JSONSerialization.data(withJSONObject: expected, options: [.sortedKeys])
            precondition(actual == wanted)
        }

        let choice = try await offer()
        precondition(choice.options == ["Here", "There"])
        api.request?.body = "New terms"
        try await refuse(choice, .choose(1))
        api.request = original
        api.request?.snoozedUntil = "2999-01-01T00:00:00Z"
        try await refuse(choice, .choose(1))
        api.request = nil
        try await refuse(choice, .choose(1))
        api.request = original
        api.duringConsent = { throw LiveProblem.denied }
        try await refuse(choice, .choose(1), .denied)
        api.duringConsent = { try await refuse(choice, .choose(1), .uncertain) }
        try await send(choice, .choose(1))
        api.duringConsent = nil
        try await send(choice, .choose(1))
        try await refuse(choice, .choose(0))
        precondition(api.writes == ["answer"])
        try verifyBody(["choices": ["**There**"], "answeredIn": "inbox"])

        api.request = .init(id: "r", category: "preference", question: "Why?", options: nil, askedAt: nil)
        let text = try await offer()
        try await send(text, .text("Here"))
        try verifyBody(["text": "Here", "answeredIn": "inbox"])

        api.request?.questions = [.init(question: "Choose", options: ["A", "B"], multiSelect: true),
                                  .init(question: "Why?")]
        let form = try await offer()
        let reply = InboxAct.form([.init(picks: [0, 1]), .init(words: "Both")])
        api.request?.questions?[0] = .init(question: "Changed", options: ["A", "B"], multiSelect: true)
        try await refuse(form, reply)
        api.request?.questions?[0] = .init(question: "Choose", options: ["B", "A"], multiSelect: true)
        try await refuse(form, reply)
        api.request?.questions?[0] = .init(question: "Choose", options: ["A", "B"], multiSelect: true)
        try await send(form, reply)
        let parts: [[String: Any]] = [["choices": ["A", "B"]], ["text": "Both"]]
        try verifyBody(["questions": parts, "answeredIn": "inbox"])

        api.request = original
        api.request?.planId = "p"
        let approval = try await offer()
        let ready = api.plan
        api.plan = PlanBrief(status: "approved", ready: true, text: ready.text)
        try await refuse(approval, .approve)
        api.plan = PlanBrief(status: "proposed", ready: false, text: ready.text)
        try await refuse(approval, .approve)
        api.plan = ready
        api.duringConsent = { throw LiveProblem.denied }
        try await refuse(approval, .approve, .denied)
        api.duringConsent = nil
        try await send(approval, .approve)
        precondition(api.writes.last == "approve")

        let before = api.consent
        api.duringConsent = { throw LiveProblem.denied }
        api.request = original
        let skip = try await offer()
        try await send(skip, .dismiss)
        api.request?.body = "Another question"
        let later = try await offer()
        try await send(later, .snooze(.hour))
        precondition(api.consent == before && Array(api.writes.suffix(2)) == ["dismiss", "snooze"])
        print("Watch Inbox checks passed")
    }
}
