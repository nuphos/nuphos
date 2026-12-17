import Foundation
import Observation

/// A received runtime document, never a client-owned execution state machine.
struct RuntimeObservation: Equatable, Sendable {
    let snapshot: JSONValue
    let observedAt: TimeInterval
    var epoch: String? { snapshot["epoch"]?.stringValue }
    var revision: Double? { snapshot["revision"]?.numberValue }
    var phase: String? { snapshot["phase"]?.stringValue }
    /// Desktop's `runtimeMayAcceptLater`: a message this runtime cannot take
    /// now waits in the session queue. Only a runtime too old to report its
    /// state is not waited on.
    var mayAcceptLater: Bool { snapshot["schemaVersion"]?.numberValue == 2 || snapshot["state"]?.stringValue == "disconnected" }
    func allows(_ action: String) -> Bool {
        snapshot["schemaVersion"]?.numberValue == 2 && snapshot["actions"]?[action]?.boolValue == true
    }
    var executing: Bool { snapshot["state"]?.stringValue == "active" }
    /// The runtime is a Box or a Mac that says it can show its desktop, or already shows one.
    var canOpenDesktop: Bool {
        snapshot["canOpenDesktop"]?.boolValue == true
            || snapshot["tools"]?.arrayValue?.contains { $0["kind"]?.stringValue == "desktop" } == true
    }
    /// A user-visible turn, including a queued or running automatic continuation.
    var turnActive: Bool { executing && phase != "resume_disconnected" }
    /// Desktop's `runtimeTypingIn`: the turn answers this chat, because the chat's
    /// posts started it or were steered into it. A snapshot that names no chats,
    /// as from an older backend, shows nothing rather than a reply that never comes.
    func typing(in channelId: String) -> Bool {
        turnActive && snapshot["channelIds"]?.arrayValue?.contains { $0.stringValue == channelId } == true
    }
    /// True when the active turn explicitly targets one or more specific chats.
    var hasChannelTargets: Bool {
        snapshot["channelIds"]?.arrayValue?.isEmpty == false
    }
    /// A turn held on a question, a tool approval or any other request runs no
    /// step: the card it put in the chat is what answers it (Desktop's `Typing`).
    var holdsRequest: Bool { snapshot["requests"]?.arrayValue?.isEmpty == false }
    /// What a chat's line can say the agent is doing in its own words, as
    /// Desktop's `stepOf` ranks it: the words on the call it is running, then a
    /// command or a tool's own name (which the line never says, so nil), then
    /// its plan entry. Nil when it said nothing.
    var ownWords: String? {
        let running: Set<String> = ["running", "in_progress", "pending"]
        let tools = Array((snapshot["tools"]?.arrayValue ?? []).reversed())
        func isRunning(_ tool: JSONValue) -> Bool { running.contains(tool["status"]?.stringValue ?? "") }
        func has(_ value: JSONValue?) -> Bool { !(value?.stringValue ?? "").isEmpty }
        if let said = tools.first(where: { isRunning($0) && has($0["description"]) }) {
            return Self.oneLine(said["description"]?.stringValue ?? "")
        }
        // A command says what runs, not why; a tool's name is no sentence either.
        let shell = tools.contains { $0["terminal"]?["status"]?.stringValue == "running" && has($0["terminal"]?["command"]) }
        if shell || tools.contains(where: { isRunning($0) && has($0["title"]) }) { return nil }
        if phase == "plan", has(snapshot["label"]) { return Self.oneLine(snapshot["label"]?.stringValue ?? "") }
        return nil
    }
    /// Desktop's `heldWords`: the words its running step put on itself, or the
    /// last words while a step describes none, so one line stands through the
    /// work. A closed line forgets, so the next turn never opens on the last one's words.
    static func heldWords(previous: String, _ observation: RuntimeObservation?, open: Bool) -> String {
        guard open else { return "" }
        return observation?.ownWords ?? previous
    }
    private static func oneLine(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
    /// The turn ended while runtime-owned background tools or tasks keep running.
    var backgroundRunning: Bool {
        !turnActive && snapshot["schemaVersion"]?.numberValue == 2 && phase == "background_tools"
    }
    var paused: Bool { phase == "resume_disconnected" }
    /// A registered request a person answers (approval, plan, decision); a client tool is the device's.
    var awaitsPerson: Bool {
        snapshot["requests"]?.arrayValue?.contains { $0["kind"]?.stringValue != "client-tool" } == true
    }
    /// The server answered but had no usable status: the runtime is
    /// unreachable, or too old to report one. Time spent in the background
    /// or on another screen does not make a status unknown, it only makes
    /// the one we hold older; the next read replaces it.
    var unavailable: Bool {
        guard snapshot["schemaVersion"]?.numberValue == 2 else { return true }

        return ["disconnected", "unsupported"].contains(snapshot["state"]?.stringValue ?? "")
    }
    func accepts(_ next: Self) -> Bool {
        if let epoch, epoch == next.epoch, let revision, let other = next.revision, other < revision { return false }
        if next.observedAt < observedAt && (epoch != next.epoch || revision == next.revision) { return false }
        return true
    }
    var status: String? {
        guard snapshot["state"]?.stringValue != "disconnected" else { return "Connection lost — runtime status unavailable" }
        guard snapshot["schemaVersion"]?.numberValue == 2 else { return "Runtime status unavailable — runtime update required" }
        guard !["idle", "dormant", "cancelled"].contains(phase ?? "") else { return nil }
        return snapshot["label"]?.stringValue ?? "Runtime: \(phase ?? snapshot["state"]?.stringValue ?? "unknown")"
    }
}

/// An open question outranks a running turn, which outranks background work,
/// which outranks an unread reply (Desktop's `rowIndicator`).
enum ConversationIndicator: Equatable {
    case waiting, turn, background, unread, none

    init(_ observation: RuntimeObservation?, unread: Bool, waiting: Bool = false) {
        if waiting { self = .waiting }
        else if observation?.turnActive == true { self = .turn }
        else if observation?.backgroundRunning == true { self = .background }
        else { self = unread ? .unread : .none }
    }

    /// Which state wins when one row shows several (a folded thread parent).
    var urgency: Int {
        switch self {
        case .waiting: 4
        case .turn: 3
        case .background: 2
        case .unread: 1
        case .none: 0
        }
    }
}

/// Shared read-only observations for the chat and conversation list.
@Observable
final class RuntimeObservations {
    static let shared = RuntimeObservations()
    private final class Weak { weak var value: RuntimeObservations?; init(_ value: RuntimeObservations) { self.value = value } }
    private static var accounts: [String: Weak] = [:]

    static func forAccount(_ token: String) -> RuntimeObservations {
        if let existing = accounts[token]?.value { return existing }
        accounts = accounts.filter { $0.value.value != nil }
        let value = RuntimeObservations()
        accounts[token] = Weak(value)
        return value
    }
    private var values: [String: RuntimeObservation] = [:]
    func value(team: String, session: String) -> RuntimeObservation? { values["\(team)/\(session)"] }
    func receive(_ snapshot: JSONValue?, team: String, session: String, observedAt: TimeInterval) {
        guard let snapshot else { return }
        let key = "\(team)/\(session)"
        let next = RuntimeObservation(snapshot: snapshot, observedAt: observedAt)
        // Polls re-read the same document every few seconds. Rewriting it would
        // redraw every chat and list row that shows a status.
        guard let current = values[key] else { values[key] = next; return }
        guard current.snapshot != next.snapshot, current.accepts(next) else { return }
        values[key] = next
    }
}
