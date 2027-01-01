import Foundation

/// A list row derived from the transcript. Row IDs are stable across
/// streaming updates (same message + part → same ID) so SwiftUI updates
/// rows in place instead of replacing them; the content is what changes.
enum ChatRow: Identifiable, Equatable {
    case timestamp(id: String, date: Date)
    case user(id: String, messageId: String, text: String, images: [String], sender: ChatMessage.Sender? = nil, transfers: [TransferUpload] = [])
    case assistantText(id: String, messageId: String, text: String, streaming: Bool)
    case reasoning(id: String, part: ChatPart.ReasoningPart)
    case tool(id: String, messageId: String, part: ChatPart.ToolPart, canDecide: Bool)
    /// Consecutive tool calls and the thinking between them, shown as one
    /// activity line — the desktop's tool run.
    case toolRun(id: String, messageId: String, items: [ToolRunItem], live: Bool)
    /// Finished intermediate work folded under one header.
    case work(id: String, rows: [ChatRow], duration: TimeInterval?)
    case memory(id: String, created: Int, updated: Int)
    case memoryRecall(id: String, entries: [MemoryEntry], fetched: Int)
    /// Files the agent sent the user during that reply's turn.
    case downloads(id: String, groupId: String)

    enum ToolRunItem: Equatable, Identifiable {
        case tool(ChatPart.ToolPart, canDecide: Bool)
        case thinking(id: String, part: ChatPart.ReasoningPart)

        var id: String {
            switch self {
            case .tool(let t, _): "tool.\(t.toolCallId)"
            case .thinking(let id, _): id
            }
        }

        var tool: ChatPart.ToolPart? { if case .tool(let t, _) = self { return t }; return nil }
    }

    struct MemoryEntry: Equatable, Identifiable {
        let id: String
        let label: String
        let scope: String
    }
    /// The runtime's status line under the transcript, as on the desktop:
    /// one row whether or not the turn is running, shimmering while it is.
    case activity(text: String, live: Bool)
    /// The message being uploaded, before the server has it.
    case sending
    /// A message the server never took, kept in place to retry or edit. It
    /// carries why, so the bubble redraws when that changes.
    case failed(error: String?)
    case hint(id: String, text: String, isError: Bool)
    case event(id: String, event: ChatMessage.Event)
    /// A question someone answered, in place of the notice that told the agent.
    case answered(id: String, question: AnsweredQuestion)
    /// A chat's post, loop-guard line or typing bubble.
    case channel(id: String, item: ChannelItem)
    /// A Task's open question, at the end of its transcript.
    case question(BotQuestion)

    var id: String {
        switch self {
        case .timestamp(let id, _), .user(let id, _, _, _, _, _), .assistantText(let id, _, _, _),
             .reasoning(let id, _), .tool(let id, _, _, _), .toolRun(let id, _, _, _), .work(let id, _, _),
             .memory(let id, _, _), .memoryRecall(let id, _, _), .downloads(let id, _), .hint(let id, _, _),
             .event(let id, _), .answered(let id, _), .channel(let id, _):
            return id
        case .activity: return "activity"
        case .sending: return "sending"
        case .failed: return "failed"
        case .question(let question): return "question.\(question.id)"
        }
    }
}

extension ChatRow {
    /// A row for each open question the transcript has no card for. It comes from the pending
    /// listing, not the call, so it leaves once answered or dismissed anywhere.
    static func questions(_ open: [BotQuestion], messages: [ChatMessage]) -> [ChatRow] {
        // A secret, an integration and a plan already have their own card at the call.
        let drawn = Set(messages.flatMap(\.parts).compactMap { part -> String? in
            guard case .tool(let tool) = part else { return nil }
            if tool.toolName == "plan_create" { return tool.toolCallId }
            return tool.secretRequest != nil || tool.isIntegrationRequest ? tool.decisionRequestId : nil
        })
        return open.filter { !drawn.contains($0.request.id) }.map(ChatRow.question)
    }

    /// The row that shows a message: a person's, sent on its own or into a running turn, or an answer's first text.
    static func rowID(for messageId: String, in rows: [ChatRow]) -> String? {
        let sent = ["user.\(messageId)", "steering.\(messageId)", "event.\(messageId)"]
        return rows.first { sent.contains($0.id) }?.id ?? rows.first {
            if case .assistantText(_, messageId, _, _) = $0 { return true }
            return false
        }?.id
    }

    /// A user-role message's row, a steering receipt's too: an agent's or a
    /// system's is an event line, a person's a bubble.
    static func userRow(_ message: ChatMessage, id: String, messageId: String, fallback: ChatMessage.Sender? = nil) -> ChatRow? {
        if let event = message.event { return .event(id: id, event: event) }
        let text = message.displayText.trimmingCharacters(in: .whitespacesAndNewlines)
        let photos = message.parts.compactMap { part -> ChatPart.FilePart? in
            guard case .file(let file) = part, file.mediaType.hasPrefix("image/") else { return nil }
            return file
        }
        let transfers = uploads(message.parts.compactMap(TransferUpload.init), besides: photos.map(\.filename))
        guard !text.isEmpty || !photos.isEmpty || !transfers.isEmpty else { return nil }
        return .user(id: id, messageId: messageId, text: text, images: photos.map(\.url), sender: message.sender ?? fallback, transfers: transfers)
    }

    /// The uploads, each file that is one of the message's own photos marked with it: Android sends
    /// a photo both ways, and it shows once (#8846). The message's copy shows, because an upload
    /// expires; the file keeps its place, which is the photo's number.
    private static func uploads(_ uploads: [TransferUpload], besides photos: [String?]) -> [TransferUpload] {
        var photos = PhotoNames(photos)
        return uploads.map { upload in
            var upload = upload
            // A legacy instruction joins its names with ", ", so one name holding that was read as several files.
            let whole = upload.files.map(\.fileName).joined(separator: ", ")
            if upload.files.count > 1, let photo = photos.take(whole) {
                upload.files = [.init(fileName: whole, photo: photo)]
            } else {
                for index in upload.files.indices { upload.files[index].photo = photos.take(upload.files[index].fileName) }
            }
            return upload
        }
    }

    static func assistantRows(_ message: ChatMessage, live: Bool, lastApprovalCallId: String?) -> [ChatRow] {
        var body: [ChatRow] = []

        for segment in ToolRuns.segments(message.parts) {
            let pi: Int
            switch segment {
            case .run(let indices):
                body.append(toolRun(message, indices: indices, live: live, lastApprovalCallId: lastApprovalCallId))
                continue
            case .part(let index):
                pi = index
            }
            switch message.parts[pi] {
            case .text(let p):
                guard !p.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                body.append(.assistantText(id: "text.\(message.id).\(pi)", messageId: message.id, text: p.text, streaming: live && p.state == .streaming))
            case .reasoning(let p):
                guard !p.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                // While it is still being written the status line stands for it.
                guard !(live && pi == message.parts.count - 1) else { continue }
                body.append(.reasoning(id: "reasoning.\(message.id).\(pi)", part: p))
            case .tool(let t):
                guard !ToolRuns.isHidden(t) else { continue }
                body.append(.tool(id: "tool.\(message.id).\(t.toolCallId)", messageId: message.id, part: t, canDecide: t.toolCallId == lastApprovalCallId))
            case .other(let v) where v["type"]?.stringValue == "memory-provenance":
                let labels = v["labels"]?.objectValue ?? [:]
                func entries(_ key: String, scope: String) -> [MemoryEntry] {
                    (v[key]?.arrayValue ?? []).compactMap(\.stringValue).map { MemoryEntry(id: $0, label: labels[$0]?.stringValue ?? $0, scope: scope) }
                }
                var seen = Set<String>()
                let all = (entries("recalledPersonalIds", scope: "personal") + entries("recalledTeamIds", scope: "team")
                           + entries("fetchedPersonalIds", scope: "personal") + entries("fetchedTeamIds", scope: "team"))
                    .filter { seen.insert($0.id).inserted }
                let fetched = v["fetchedIds"]?.arrayValue?.count ?? 0
                if !all.isEmpty || fetched > 0 {
                    body.append(.memoryRecall(id: "recall.\(message.id).\(v["turnKey"]?.stringValue ?? String(pi))", entries: all, fetched: fetched))
                }
            case .data(let receipt) where receipt.name == "steering":
                if let id = receipt.data["id"]?.stringValue, let text = receipt.data["text"]?.stringValue {
                    var steer = ChatMessage.user(text)
                    steer.metadata = receipt.data["metadata"]
                    if let row = userRow(steer, id: "steering.\(id)", messageId: message.id) { body.append(row) }
                }
            case .turnInterrupted(let p):
                body.append(.hint(id: interruptedId(message.id, p.id), text: p.reason == .cancelled ? String(localized: "Stopped.") : p.message, isError: p.reason != .cancelled))
            case .other(let v) where v["type"]?.stringValue == "memory-ingest":
                let created = Int(v["memoriesCreated"]?.numberValue ?? 0), updated = Int(v["memoriesUpdated"]?.numberValue ?? 0)
                guard created + updated > 0 else { continue }
                body.append(.memory(id: "memory.\(v["eventId"]?.stringValue ?? String(pi))", created: created, updated: updated))
            default:
                continue
            }
        }

        // Once the turn is over, fold the work (narration, thinking, tools)
        // that came before the final answer into one collapsible header.
        guard !body.contains(where: { $0.id.hasPrefix("steering.") }), !live,
              let foldEnd = foldEnd(body, stopped: message.stoppedByUser == true) else {
            return body
        }
        func foldable(_ row: ChatRow) -> Bool {
            switch row {
            case .reasoning, .assistantText: return true
            case .tool(_, _, let t, _): return t.kind != .plan && t.kind != .question && t.state != .approvalRequested && ThreadReference(t) == nil && ToolCard(t) == nil
            case .toolRun(_, _, let items, _): return !items.contains { $0.tool?.state == .approvalRequested }
            default: return false
            }
        }
        let intermediate = body[..<foldEnd].filter(foldable)
        guard intermediate.reduce(0, { $0 + workSteps($1) }) >= 2 else { return body }

        // One fold per turn, like the desktop: rows that stay visible (thread
        // badges, plans, questions) are lifted out below it instead of
        // splitting it into several folds that each claim the whole duration.
        let start = body.firstIndex(where: foldable)!
        let work = ChatRow.work(id: "work.\(message.id).\(body[start].id)", rows: intermediate, duration: workDuration(message))
        return Array(body[..<start]) + [work] + body[start..<foldEnd].filter { !foldable($0) } + body[foldEnd...]
    }

    /// Where the fold ends. A turn that finished folds up to its answer; a turn
    /// the runtime cut short folds up to the interruption notice, keeping any
    /// answer text that ran just before it out in the open alongside the notice.
    private static func foldEnd(_ body: [ChatRow], stopped: Bool) -> Int? {
        if let notice = body.lastIndex(where: { if case .hint = $0 { return true }; return false }) {
            var split = notice
            while split > 0, case .assistantText = body[split - 1] { split -= 1 }
            return split
        }
        if stopped { return body.count }

        return body.lastIndex(where: { if case .assistantText = $0 { return true }; return false })
    }

    /// How many steps a folded row stands for; narration is not a step.
    static func workSteps(_ row: ChatRow) -> Int {
        switch row {
        case .toolRun(_, _, let items, _): items.filter { $0.tool != nil }.count
        case .assistantText: 0
        default: 1
        }
    }

    private static func toolRun(_ message: ChatMessage, indices: [Int], live: Bool, lastApprovalCallId: String?) -> ChatRow {
        let items: [ToolRunItem] = indices.compactMap { pi in
            switch message.parts[pi] {
            case .tool(let t): .tool(t, canDecide: t.toolCallId == lastApprovalCallId)
            case .reasoning(let p): .thinking(id: "reasoning.\(message.id).\(pi)", part: p)
            default: nil
            }
        }
        let latest = items.last { $0.tool != nil }?.tool
        let first = items.first { $0.tool != nil }?.tool?.toolCallId ?? String(indices[0])
        return .toolRun(id: "run.\(message.id).\(first)", messageId: message.id, items: items, live: live && latest.map { !$0.isFinished } == true)
    }

    private static func workDuration(_ message: ChatMessage) -> TimeInterval? {
        var start: Double?
        var end: Double?
        for part in message.parts {
            if case .tool(let t) = part {
                if let s = t.startedAt { start = min(start ?? s, s) }
                if let c = t.completedAt { end = max(end ?? c, c) }
            }
        }
        guard let start, let end, end > start else { return nil }
        return (end - start) / 1000
    }
}

extension ChatRow {
    typealias TimelineEvent = AgentConversationDetail.TimelineEvent

    /// Where the session's timeline events sit among the loaded messages, as on
    /// the desktop: before the first message newer than the event, or after the
    /// last one. A message without a time yet is still being written and is not
    /// compared, so an event does not move once that message gets its time. An
    /// event older than the first loaded message waits while earlier history
    /// is unloaded — it may belong further back.
    static func placeTimeline(
        _ events: [TimelineEvent], messageDates: [Date?], hasEarlier: Bool
    ) -> (before: [Int: [TimelineEvent]], trailing: [TimelineEvent]) {
        var before: [Int: [TimelineEvent]] = [:]
        var trailing: [TimelineEvent] = []
        for event in events {
            guard let index = messageDates.firstIndex(where: { $0.map { $0 > event.at } ?? false }) else {
                trailing.append(event)
                continue
            }
            if index > 0 || !hasEarlier { before[index, default: []].append(event) }
        }
        return (before, trailing)
    }

    static func timelineRow(_ event: TimelineEvent) -> ChatRow {
        .hint(id: "event.\(event.at.timeIntervalSince1970).\(event.text)", text: event.text, isError: false)
    }
}

extension ChatRow {
    /// Why the last turn failed, when the transcript itself says so.
    static func shownFailure(in messages: [ChatMessage]) -> String? {
        guard let last = messages.last, last.role == .assistant else { return nil }
        for part in last.parts.reversed() {
            if case .turnInterrupted(let p) = part, p.reason != .cancelled { return p.message }
        }
        return nil
    }

    static func interruptedId(_ messageId: String, _ partId: String) -> String { "interrupted.\(messageId).\(partId)" }

    /// What Copy puts on the clipboard for a failed turn's line, as on the
    /// desktop: the headline, the error and when it happened.
    static func failureReport(rowId: String, in messages: [ChatMessage]) -> String? {
        for message in messages.reversed() {
            for case .turnInterrupted(let p) in message.parts where p.reason != .cancelled && interruptedId(message.id, p.id) == rowId {
                return [p.reason == .timeout ? String(localized: "Turn timed out.") : String(localized: "Turn failed."), p.message, p.createdAt].joined(separator: "\n")
            }
        }
        return nil
    }

    /// The latest turn's failure line and the viewer's own prompt Retry would
    /// resend, as on the desktop. A stopped turn is not offered, nor a prompt
    /// with files (resending only its text would ask something else), nor a
    /// teammate's prompt in a shared chat.
    static func failedTurn(in messages: [ChatMessage], userId: String?, foreignChat: Bool) -> (rowId: String, prompt: String)? {
        guard messages.count >= 2, let reply = messages.last, reply.role == .assistant else { return nil }
        let asked = messages[messages.count - 2]
        guard let p = reply.parts.reversed().lazy.compactMap({ part -> ChatPart.TurnInterruptedPart? in
            if case .turnInterrupted(let p) = part { return p }; return nil
        }).first, p.reason != .cancelled, asked.role == .user, asked.event == nil else { return nil }
        if let senderId = asked.metadata?["sender"]?["id"]?.stringValue {
            guard senderId == userId else { return nil }
        } else if foreignChat { return nil }
        var texts: [String] = []
        for part in asked.parts {
            guard case .text(let t) = part else { return nil }
            texts.append(t.text)
        }
        let prompt = texts.joined().trimmingCharacters(in: .whitespacesAndNewlines)
        return prompt.isEmpty ? nil : (interruptedId(reply.id, p.id), prompt)
    }
}
