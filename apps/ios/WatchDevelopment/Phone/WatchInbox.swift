import CryptoKit
import Foundation

@MainActor
protocol InboxAPI: AnyObject {
    func inboxRows(valid: () -> Bool) async throws -> [AgentConversation]
    func checkConsent() async throws
    func answerInbox(session: String, request: String, body: [String: Any]) async throws
    func resolveInbox(session: String, request: String) async throws
    func snoozeInbox(session: String, request: String, until: Date) async throws
    func planBrief(_ id: String) async throws -> PlanBrief
    func decidePlan(_ id: String, approve: Bool) async throws
}

/// What a plan approval shows on the wrist, read again from the plan itself before it is decided.
struct PlanBrief: Equatable {
    let status: String
    let ready: Bool
    let text: String
}

/// How one open question is put to the wrist. `raw` holds what an answer sends, option by option,
/// while the item carries the shortened plain text the watch shows.
struct InboxShape {
    var kind: InboxItem.Kind
    var why: InboxItem.Why?
    var steps: [InboxStep] = []
    var raw: [[String]] = []
    var free = false
    var note = ""
}

/// Watch Inbox. The phone lists the
/// open questions, sends a compact projection with opaque handles, and
/// re-reads the question before every write. The watch never learns a session
/// or request identifier.
@MainActor
final class InboxHub {
    private struct Offer {
        let session, request, check: String
        let plan: String?
        let shape: InboxShape
    }
    private var offered: [UUID: Offer] = [:]
    private var receipts: [UUID: (tag: String, done: Bool)] = [:]
    private var pending = Set<UUID>()

    static let limits = (steps: 8, options: 20, option: 200, question: 160, body: 400, note: 700)

    /// Markdown made plain for a small screen: links keep their words and show their host, marks go,
    /// and nothing invisible stays. Nothing else is dropped.
    static func watchText(_ string: String, limit: Int) -> String {
        var text = string.unicodeScalars.filter {
            $0 == "\n" || !([.format, .control].contains($0.properties.generalCategory))
        }.map(String.init).joined()
        if let link = try? NSRegularExpression(pattern: "\\[([^\\]]*)\\]\\(\\s*<?([^)\\s>]*)[^)]*\\)") {
            let whole = NSRange(text.startIndex..., in: text)
            let matches = link.matches(in: text, range: whole).reversed()
            for match in matches {
                guard let all = Range(match.range, in: text), let label = Range(match.range(at: 1), in: text),
                      let target = Range(match.range(at: 2), in: text) else { continue }
                let host = URL(string: String(text[target]))?.host ?? ""
                let words = String(text[label])
                text.replaceSubrange(all, with: host.isEmpty || words == host ? words : "\(words) (\(host))")
            }
        }
        let lines = text.components(separatedBy: .newlines).map { raw -> String in
            var line = raw.trimmingCharacters(in: .whitespaces)
            while line.hasPrefix("#") || line.hasPrefix(">") { line.removeFirst(); line = line.trimmingCharacters(in: .whitespaces) }
            if line.hasPrefix("- ") || line.hasPrefix("* ") { line = "• " + line.dropFirst(2) }
            return line.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "")
                .replacingOccurrences(of: "`", with: "")
        }
        var out: [String] = []
        for line in lines where !(line.isEmpty && out.last?.isEmpty != false) { out.append(line) }
        return String(out.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
    }

    /// What the wrist can do with a question: every kind but a secret or a connection, which stay
    /// unsupported with the reason shown.
    static func shape(_ q: BotQuestion, brief: PlanBrief?) -> InboxShape {
        let r = q.request, cap = limits
        if q.secretPart != nil || r.secretName != nil || r.fields != nil
            || (r.category == "credential" && (r.options ?? []).isEmpty) { return InboxShape(kind: .unsupported, why: .secret) }
        if q.connectable { return InboxShape(kind: .unsupported, why: .connect) }
        var notes: [String] = []
        if let files = r.files, !files.isEmpty { notes.append(String(localized: "\(files.count) files are attached separately. The watch can't open them.")) }
        if r.planId != nil {
            guard let brief, brief.status == "proposed", brief.ready else { return InboxShape(kind: .unsupported, why: .plan) }
            return InboxShape(kind: .approval, note: (notes + [brief.text]).joined(separator: "\n"))
        }
        if let desktop = r.desktop {
            notes.append(String(localized: "Do this on the computer \"\(watchText(desktop.title, limit: 60))\", then tap the button below."))
            let done = (r.options ?? []).first(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) ?? "I'm done"
            return InboxShape(kind: .choice, steps: [InboxStep(text: "", options: [watchText(done, limit: cap.option)], multi: false, free: false)],
                              raw: [[done]], note: notes.joined(separator: "\n"))
        }
        let notice = notes.joined(separator: "\n")
        func step(_ item: AgentConversation.DecisionQuestion) -> (InboxStep, [String])? {
            let options = (item.options ?? []).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            guard options.count <= cap.options, options.allSatisfy({ $0.utf16.count <= cap.option }) else { return nil }
            return (InboxStep(text: watchText(item.question, limit: cap.question), options: options.map { watchText($0, limit: cap.option) },
                              multi: item.multiSelect == true, free: true), options)
        }
        if let form = q.form {
            let parts = form.compactMap(step)
            guard form.count <= cap.steps, parts.count == form.count else { return InboxShape(kind: .unsupported, why: .size) }
            return InboxShape(kind: .form, steps: parts.map(\.0), raw: parts.map(\.1), free: true, note: notice)
        }
        let options = q.options ?? []
        if options.isEmpty {
            return q.typed ? InboxShape(kind: .text, free: true, note: notice) : InboxShape(kind: .unsupported, why: .other)
        }
        guard options.count <= cap.options, options.allSatisfy({ $0.utf16.count <= cap.option }) else {
            return InboxShape(kind: .unsupported, why: .size)
        }
        return InboxShape(kind: .choice, steps: [InboxStep(text: "", options: options.map { watchText($0, limit: cap.option) }, multi: false, free: q.typed)],
                          raw: [options], free: q.typed, note: notice)
    }

    // Binds the reviewed text, order, kind and what an answer would send, so a changed question is refused.
    static func check(_ q: BotQuestion, shape: InboxShape) -> String {
        let value: [Any] = [q.sessionId, q.request.id, q.request.question, q.request.body ?? "", shape.kind.rawValue,
                            shape.why?.rawValue ?? "", shape.raw, q.form?.map(\.question) ?? [], shape.steps.map(\.multi), shape.free, shape.note,
                            q.request.planId ?? ""]
        let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private var ids: [String: UUID] = [:]

    func snapshot(api: InboxAPI, valid: () -> Bool, now: Date = Date()) async throws -> InboxSnapshot {
        let rows = try await api.inboxRows(valid: valid)
        guard valid() else { throw LiveProblem.changed }
        let byId = Dictionary(rows.map { ($0.sessionId, $0) }, uniquingKeysWith: { first, _ in first })
        let all = BotQuestions.open(rows: rows)
        let snoozed = BotQuestions.inbox(all, now: now, snoozed: true).count
        let listed = BotQuestions.grouped(BotQuestions.inbox(all, now: now)).flatMap { $0 }
        var briefs: [String: PlanBrief] = [:]
        var asked = Set<String>()
        for q in listed.prefix(30) {
            guard let plan = q.request.planId, asked.count < 8, asked.insert(plan).inserted else { continue }
            briefs[plan] = try? await api.planBrief(plan)
            guard valid() else { throw LiveProblem.changed }
        }
        offered = [:]
        var live: [String: UUID] = [:]
        var items: [InboxItem] = []
        var budget = 36000
        for q in listed {
            guard items.count < 30 else { break }
            let source = byId[q.sourceId]
            let shape = Self.shape(q, brief: q.request.planId.flatMap { briefs[$0] })
            let own = Self.watchText(q.ownBody ?? "", limit: 4000)
            let body = ([String(own.prefix(Self.limits.body))] + [shape.note]).filter { !$0.isEmpty }.joined(separator: "\n\n")
            let name = String((source?.displayTitle ?? q.title).prefix(80))
            let avatar = source?.avatar.flatMap { LiveTarget.bundled.contains($0) ? $0 : nil }
            let check = Self.check(q, shape: shape)
            // Same question, same handle, so an open detail survives a refresh.
            let id = ids[check] ?? UUID()
            let item = InboxItem(id: id, check: check, source: name, avatar: avatar,
                                 task: q.sessionId != q.sourceId, title: Self.watchText(q.request.question, limit: 240),
                                 body: body, cut: own.count > Self.limits.body,
                                 options: shape.kind == .choice ? shape.steps[0].options : [], kind: shape.kind,
                                 asked: q.askedDate, steps: shape.kind == .form ? shape.steps : [], free: shape.free, why: shape.why)
            guard let size = try? JSONEncoder().encode(item).count, size + 1 <= budget else { break }
            budget -= size + 1
            live[check] = id
            offered[id] = Offer(session: q.sessionId, request: q.request.id, check: check, plan: q.request.planId, shape: shape)
            items.append(item)
        }
        ids = live
        receipts = receipts.filter { offered[$0.key] != nil || pending.contains($0.key) }
        return InboxSnapshot(items: items, waiting: listed.count, snoozed: snoozed)
    }

    /// The answer body for a reply, or nil when the offer does not take it.
    private func answerBody(_ act: InboxAct, offer: Offer) throws -> [String: Any]? {
        func words(_ text: String) throws -> String {
            guard let value = try? clean(text), value == text else { throw LiveProblem.large }
            return value
        }
        let shape = offer.shape
        switch act {
        case .choose(let index):
            guard shape.kind == .choice, let options = shape.raw.first, options.indices.contains(index) else { throw LiveProblem.outdated }
            return ["choices": [options[index]]]
        case .text(let text):
            guard shape.free, shape.kind == .text || shape.kind == .choice else { throw LiveProblem.outdated }
            return ["text": try words(text)]
        case .form(let replies):
            guard shape.kind == .form, replies.count == shape.raw.count else { throw LiveProblem.outdated }
            var parts: [[String: Any]] = []
            for (index, reply) in replies.enumerated() {
                let options = shape.raw[index]
                if let text = reply.words {
                    guard reply.picks.isEmpty, shape.steps[index].free else { throw LiveProblem.outdated }
                    parts.append(["text": try words(text)])
                } else {
                    guard !reply.picks.isEmpty, Set(reply.picks).count == reply.picks.count,
                          reply.picks.allSatisfy(options.indices.contains),
                          shape.steps[index].multi || reply.picks.count == 1 else { throw LiveProblem.outdated }
                    parts.append(["choices": reply.picks.map { options[$0] }])
                }
            }
            return parts.count == 1 ? parts[0] : ["questions": parts]
        case .approve, .reject, .snooze, .dismiss:
            return nil
        }
    }

    func act(_ handle: UUID, check: String, act: InboxAct, api: InboxAPI, valid: () -> Bool,
             now: Date = Date()) async throws -> UUID {
        guard valid(), let offer = offered[handle], offer.check == check else { throw LiveProblem.outdated }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let tag = SHA256.hash(data: try encoder.encode(act)).map { String(format: "%02x", $0) }.joined()
        if let prior = receipts[handle] {
            guard prior.tag == tag else { throw LiveProblem.outdated }
            if prior.done { return handle }
        }
        var answer = try answerBody(act, offer: offer)
        answer?["answeredIn"] = "inbox"
        let approval: Bool? = act == .approve ? true : act == .reject ? false : nil
        if approval != nil { guard offer.shape.kind == .approval, offer.plan != nil else { throw LiveProblem.outdated } }
        guard pending.insert(handle).inserted else { throw LiveProblem.uncertain }
        defer { pending.remove(handle) }
        if answer != nil || approval != nil { try await api.checkConsent() }
        guard valid() else { throw LiveProblem.changed }
        let rows = try await api.inboxRows(valid: valid)
        guard valid() else { throw LiveProblem.changed }
        // Still open, not snoozed, still the same reviewed question and, for a plan, the same plan.
        guard let q = BotQuestions.open(rows: rows).first(where: {
                  $0.sessionId == offer.session && $0.request.id == offer.request }),
              !q.request.isSnoozed(at: now) else { throw LiveProblem.outdated }
        var brief: PlanBrief?
        if let plan = offer.plan {
            do { brief = try await api.planBrief(plan) }
            catch let problem as LiveProblem { throw problem }
            catch { throw LiveProblem.service }
            guard valid() else { throw LiveProblem.changed }
        }
        guard Self.check(q, shape: Self.shape(q, brief: brief)) == offer.check else { throw LiveProblem.outdated }
        try Task.checkCancellation()
        do {
            if let approval, let plan = offer.plan {
                try await api.decidePlan(plan, approve: approval)
            } else if let answer {
                try await api.answerInbox(session: offer.session, request: offer.request, body: answer)
            } else if act == .dismiss {
                try await api.resolveInbox(session: offer.session, request: offer.request)
            } else if case .snooze(let preset) = act {
                let times = Snooze.times(from: now)
                guard let until = preset == .hour ? times.first?.until : (times.count > 1 ? times[1].until : nil)
                else { throw LiveProblem.outdated }
                try await api.snoozeInbox(session: offer.session, request: offer.request, until: until)
            }
        } catch let problem as LiveProblem where [.outdated, .login, .denied, .changed].contains(problem) {
            throw problem
        } catch {
            receipts[handle] = (tag, false)
            throw LiveProblem.uncertain
        }
        receipts[handle] = (tag, true)
        return handle
    }
}

#if !WATCH_INBOX_CHECKS
extension WatchConversationClient: InboxAPI {
    func inboxRows(valid: () -> Bool) async throws -> [AgentConversation] {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let raw = try decoder.singleValueContainer().decode(String.self)
            if let date = NuphosAPI.parseDate(raw) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "date"))
        }
        var params = ["teamId": teamId, "scope": "mine", "pendingDecision": "true", "limit": "100",
                      "includeOnboarding": "true", "sort": "activity", "archived": "exclude"]
        var rows: [AgentConversation] = []
        var cursors = Set<String>()
        for _ in 0..<10 {
            guard valid() else { throw LiveProblem.changed }
            let page: AgentConversationsPage
            do { page = try decoder.decode(AgentConversationsPage.self, from: await get("agent/conversations", query: params)) }
            catch let problem as LiveProblem { throw problem }
            catch { throw LiveProblem.service }
            rows += page.rows
            guard page.hasMore, let next = page.nextCursor, !next.isEmpty, cursors.insert(next).inserted else { break }
            params["cursor"] = next
        }
        return rows
    }

    func answerInbox(session: String, request: String, body: [String: Any]) async throws {
        guard UUID(uuidString: session) != nil, PhoneQuestions.validID(request) else { throw LiveProblem.outdated }
        _ = try await post("agent/conversations/" + session + "/decisions/" + request + "/answer", body: body)
    }

    func resolveInbox(session: String, request: String) async throws {
        guard UUID(uuidString: session) != nil, PhoneQuestions.validID(request) else { throw LiveProblem.outdated }
        _ = try await post("agent/conversations/" + session + "/decisions/" + request + "/resolve",
                           body: ["resolution": "dismissed"])
    }

    func snoozeInbox(session: String, request: String, until: Date) async throws {
        guard UUID(uuidString: session) != nil, PhoneQuestions.validID(request) else { throw LiveProblem.outdated }
        _ = try await post("agent/conversations/" + session + "/decisions/" + request + "/snooze",
                           body: ["until": ISO8601DateFormatter().string(from: until)])
    }

    func planBrief(_ id: String) async throws -> PlanBrief {
        guard PhoneQuestions.validID(id) else { throw LiveProblem.outdated }
        let json: JSONValue
        do { json = try JSONDecoder().decode(JSONValue.self, from: await get("agent/plans/" + id, query: ["teamId": teamId])) }
        catch let problem as LiveProblem { throw problem }
        catch { throw LiveProblem.service }
        guard let plan = Plan(json: json["plan"] ?? json), plan.id == id else { throw LiveProblem.service }
        func clip(_ text: String, _ limit: Int) -> String { InboxHub.watchText(text, limit: limit) }
        var lines = [String(localized: "Plan: \(clip(plan.title, 80))")]
        if !plan.overview.isEmpty { lines.append(clip(plan.overview, 200)) }
        if !plan.steps.isEmpty {
            let titles = plan.steps.prefix(5).map { clip($0.title, 40) }.joined(separator: String(localized: "Plan step separator", defaultValue: ", ", comment: "Between step titles in a plan summary"))
            lines.append(String(localized: "Steps \(plan.steps.count): \(titles)") + (plan.steps.count > 5 ? "…" : ""))
        }
        if let cost = plan.costSummary, !cost.isEmpty { lines.append(String(localized: "Cost: \(clip(cost, 120))")) }
        if let risk = plan.riskWorstCase, !risk.isEmpty { lines.append(String(localized: "Worst case: \(clip(risk, 120))")) }
        return PlanBrief(status: plan.status, ready: plan.isReadyForApproval,
                         text: String(lines.joined(separator: "\n").prefix(InboxHub.limits.note)))
    }

    func decidePlan(_ id: String, approve: Bool) async throws {
        guard PhoneQuestions.validID(id) else { throw LiveProblem.outdated }
        _ = try await patch("agent/plans/" + id,
                            body: ["status": approve ? "approved" : "rejected", "teamId": teamId])
    }
}
#endif
