import Foundation
import Observation

/// Open questions read from the pending listing, as the desktop's Inbox reads
/// them, and answered from their cards. The Inbox shows them all; a Bot's chat
/// only those under the Bot.
@Observable
final class OpenQuestions {
    let teamId: String
    /// False until the first listing lands.
    private(set) var loaded = false
    private var listed: [BotQuestion] = []
    /// Answered here; hidden until the listing no longer has them open.
    private var answered: Set<String> = []
    /// Why the last answer to a question failed, by `BotQuestion.id`, until it is answered again.
    private(set) var failures: [String: String] = [:]
    /// Answers given here, shown in the chat until it returns the posts that record them (`SubmittedAnswer`).
    private(set) var answeredCards: [String: BotQuestion] = [:]
    private(set) var submitted: [SubmittedAnswer] = []
    /// The files each question attaches, by `BotQuestion.id`, once read.
    private(set) var attachments: [String: [TransferDownloadGroup.File]] = [:]
    /// Where a sheet closed without sending was left, by `BotQuestion.id`, so opening it again loses nothing.
    @ObservationIgnored var drafts: [String: QuestionDraft] = [:]
    let token: String

    init(token: String, teamId: String) {
        self.token = token
        self.teamId = teamId
    }

    /// A file group a question's body cites, with fresh links. Team-scoped, so any member who sees
    /// the question can read it, whichever conversation pushed it.
    func transferGroup(_ groupId: String) async throws -> TransferDownloadGroup {
        try await WorkspaceAPI.request("teams/\(teamId)/file-transfers/\(groupId)/download", token: token)
    }

    /// What `refs`, at most 50, are now for the viewer, or nil if they could not be read.
    func resolve(_ refs: [EntityRef]) async -> [EntityRef: ResolvedEntity]? {
        let body = JSONValue.object(["refs": .array(refs.map { .object(["kind": .string($0.kind.rawValue), "id": .string($0.id)]) })])
        guard let read: Resolved = try? await WorkspaceAPI.request("teams/\(teamId)/entity-refs/resolve",
                                                                 token: token, method: "POST", body: body) else { return nil }
        let found = Dictionary(read.refs.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
        // One the answer leaves out is one the viewer cannot see.
        return Dictionary(uniqueKeysWithValues: refs.map { ($0, found[$0] ?? .unavailable($0)) })
    }

    private struct Resolved: Decodable { let refs: [ResolvedEntity] }

    /// Reads the files a question attaches, once: its card counts them and its sheet lists them.
    /// Returns why they could not be read.
    @discardableResult
    func loadAttachments(_ question: BotQuestion) async -> Error? {
        guard attachments[question.id] == nil, let groups = question.request.files, !groups.isEmpty else { return nil }
        var files: [TransferDownloadGroup.File] = []
        for group in groups {
            do { files += try await transferGroup(group).readyFiles } catch { return error }
        }
        attachments[question.id] = files
        return nil
    }

    /// "11 attachments", or "Attachments · 11" with a `separator`; without the count until they are
    /// read, and nil when the question attaches none.
    func attachmentsLabel(_ question: BotQuestion, separator: String? = nil) -> String? {
        guard let groups = question.request.files, !groups.isEmpty else { return nil }
        let title = String(localized: "Attachments")
        guard let count = attachments[question.id]?.count else { return title }
        if count == 0 { return nil }
        if let separator { return "\(title)\(separator)\(count)" }
        return count == 1 ? String(localized: "1 attachment") : String(localized: "\(count) attachments")
    }


    /// Every open question: the listing, less what was answered here. A chat shows them all.
    var list: [BotQuestion] { listed.filter { !answered.contains($0.id) } }
    /// What the Inbox lists and its badge counts: those not snoozed, one per computer screen. One whose
    /// time passes is back with the next listing.
    var waiting: [BotQuestion] { BotQuestions.inbox(listed, answered: answered, now: .now) }
    /// The Inbox's Snoozed section, soonest back first.
    var snoozed: [BotQuestion] { BotQuestions.inbox(listed, answered: answered, now: .now, snoozed: true) }

    /// The question open beside the list, or pushed over it on iPhone.
    var selected: String?
    /// The Inbox's list by the conversation that asked.
    var groups: [[BotQuestion]] { BotQuestions.grouped(waiting) }

    /// The question to open after `id`.
    func next(after id: String) -> String? { BotQuestions.next(after: id, in: groups) }

    /// Which of the listing's questions this list shows: all of them, or a Bot's; kept for refreshes after a save.
    @ObservationIgnored private var pick: @MainActor ([AgentConversation]) -> [BotQuestion] = BotQuestions.open

    func refresh(pick: (@MainActor ([AgentConversation]) -> [BotQuestion])? = nil) async {
        if let pick { self.pick = pick }
        do {
            var rows: [AgentConversation] = []
            var cursor: String?
            // Bounded like the desktop's: a cursor never repeats a page.
            for _ in 0..<10 {
                let page = try await NuphosAPI.conversations(
                    token: token, teamId: teamId, cursor: cursor, limit: 100, pendingDecision: true, includeOnboarding: true)
                rows += page.rows
                guard page.hasMore, let next = page.nextCursor, next != cursor else { break }
                cursor = next
            }
            // A Bot's group wears its face, even before the Bot list loads.
            await MainActor.run { BotFaces.shared.learn(rows) }
            listed = self.pick(rows)
            answered.formIntersection(listed.map(\.id))
            // Answered elsewhere: nothing stays open on it.
            if let selected, !list.contains(where: { $0.id == selected }) { self.selected = nil }
            loaded = true
        } catch {
            // Kept as they were; the next poll tries again.
        }
    }

    /// The asking conversation's credential selection, for an integration card to add to;
    /// nil, with why on its card, if it could not be read.
    func storedSelection(for question: BotQuestion) async -> CredentialSelection? {
        failures[question.id] = nil
        do {
            let detail = try await NuphosAPI.conversationDetail(token: token, teamId: teamId, sessionId: question.sessionId, tail: 1)
            // None stored is still stored: nothing it leaves unset is sent as empty.
            return CredentialSelection(json: detail.credentialAccess ?? .object([:]))
        } catch {
            failures[question.id] = error.localizedDescription
            return nil
        }
    }

    /// Answers a question naming the member's own credentials: adds them to the asking conversation's
    /// stored selection, nothing else. `connected` is the member's own, nil when they could not be read;
    /// either way short of all of them is said on the card.
    func useOwn(_ ids: [String], for question: BotQuestion, connected: Set<String>?) async {
        guard let connected else {
            failures[question.id] = String(localized: "Couldn't load your credentials. Try again.")
            return
        }
        guard ids.allSatisfy(connected.contains) else {
            failures[question.id] = String(localized: "Connect it in Connectors on Nuphos Desktop first.")
            return
        }
        guard var selection = await storedSelection(for: question) else { return }
        selection.ids["personalCredentialIds", default: []].formUnion(ids)
        await select(selection, for: question)
    }

    /// Says on its card why a step before answering it failed, or clears that with nil.
    func fail(_ question: BotQuestion, _ why: String?) {
        failures[question.id] = why
    }

    /// Saves the asking conversation's selection, as its credential picker would. The server
    /// answers the question once it adds a provider asked for; the card leaves with the listing,
    /// or says why it is still open.
    func select(_ selection: CredentialSelection, for question: BotQuestion) async {
        failures[question.id] = nil
        do {
            try await AgentChatAPI.updateCredentials(token: token, teamId: teamId, sessionId: question.sessionId, selection: selection)
        } catch {
            failures[question.id] = error.localizedDescription
            return
        }
        await refresh()
        if listed.contains(where: { $0.id == question.id }) {
            failures[question.id] = String(localized: "The selection adds no credential this question asks for.")
        }
    }

    /// Answers a question: the server wakes the agent that asked with the answer, and no
    /// message is sent. Hidden at once; if the answer is refused, the question comes back with why.
    /// `inInbox` tells the server it was given in the Inbox, which the chat's record of it says (#3548).
    func answer(_ question: BotQuestion, with answer: DecisionAnswer, inInbox: Bool = false) async {
        var body = answer.json
        if inInbox, case .object(var fields) = body {
            fields["answeredIn"] = .string("inbox")
            body = .object(fields)
        }
        let record = inInbox ? nil : SubmittedAnswer(question, answer: answer, at: .now)
        if let record { answeredCards[record.id] = question; submitted.append(record) }
        let sent = await close(question) {
            _ = try await AgentChatAPI.send(
                "POST", "agent/conversations/\(question.sessionId)/decisions/\(question.request.id)/answer",
                query: [URLQueryItem(name: "teamId", value: self.teamId)], token: self.token, body: body)
        }
        if sent { drafts[question.id] = nil } else if let record { answeredCards[record.id] = nil; submitted.removeAll { $0.id == record.id } }
    }

    /// A question's secret reached the runtime, which answers it: its card gives way to a line that says so.
    func saved(_ question: BotQuestion, note: String) async {
        submitted.append(SubmittedAnswer(id: question.request.id, note: note, at: .now))
        answered.insert(question.id)
        failures[question.id] = nil
        await refresh()
    }

    /// Closes a question unanswered: the agent that asked is told it was dismissed, and why when
    /// `reason` is given. Hidden at once, and back with why if refused.
    func dismiss(_ question: BotQuestion, reason: String? = nil) async {
        await close(question) {
            try await AgentChatAPI.resolveDecision(
                token: self.token, teamId: self.teamId, sessionId: question.sessionId,
                requestId: question.request.id, resolution: "dismissed", reason: reason)
        }
    }

    /// Sets a question aside in the Inbox until `until`, or brings it back with nil: it stays open in
    /// its chat, and the agent is not told. The next question opens in its place.
    func snooze(_ question: BotQuestion, until: Date?) async {
        failures[question.id] = nil
        if until != nil, selected == question.id { selected = next(after: question.id) }
        do {
            try await AgentChatAPI.snoozeDecision(
                token: token, teamId: teamId, sessionId: question.sessionId, requestId: question.request.id, until: until)
        } catch {
            failures[question.id] = error.localizedDescription
            if selected == nil { selected = question.id }
            return
        }
        await refresh()
    }

    /// Hides the question and, in the Inbox, opens the next one, then sends the reply.
    /// False when it was refused.
    @discardableResult
    private func close(_ question: BotQuestion, _ request: () async throws -> Void) async -> Bool {
        if selected == question.id { selected = next(after: question.id) }
        answered.insert(question.id)
        failures[question.id] = nil
        do {
            try await request()
            return true
        } catch {
            answered.remove(question.id)
            failures[question.id] = error.localizedDescription
            // Back to it, with why, unless another question is open by now.
            if selected == nil { selected = question.id }
            return false
        }
    }
}
