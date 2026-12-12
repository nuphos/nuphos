import Foundation

/// A live Nuphos object a post names (#6602): a to-do, Trigger, Inbox card, or Bot or Task.
/// A post carries one as an `entity-ref` part, shown under it, or links one mid-sentence as
/// `[title](nuphos://<kind>/<id>)`, shown as a chip.
struct EntityRef: Hashable, Sendable {
    enum Kind: String, Decodable, Sendable { case todo, trigger, decision, thread }

    let kind: Kind
    let id: String

    /// An `entity-ref` part.
    init?(part: JSONValue) {
        guard part["type"]?.stringValue == "entity-ref",
              let kind = part["kind"]?.stringValue.flatMap(Kind.init(rawValue:)),
              let id = part["id"]?.stringValue else { return nil }
        self.init(kind: kind, id: id)
    }

    /// The object a chip link names.
    init?(url: URL) {
        guard url.scheme == "nuphos", let kind = url.host().flatMap(Kind.init(rawValue:)) else { return nil }
        let id = String(url.path().dropFirst())
        guard id.wholeMatch(of: Self.id) != nil else { return nil }
        self.init(kind: kind, id: id)
    }

    init(kind: Kind, id: String) {
        self.kind = kind
        self.id = id
    }

    /// The link that opens it, as a chip's does.
    var url: URL { URL(string: "nuphos://\(kind.rawValue)/\(id)")! }

    // An ObjectId, UUID or tool call id, as long as resolve takes; any other link stays a link.
    private static let id = #/[A-Za-z0-9_-]{1,100}/#
    private static let link = #/\]\(nuphos://(todo|trigger|decision|thread)/([A-Za-z0-9_-]{1,100})\)/#

    /// The objects `text` links to, each once.
    static func linked(in text: String) -> [EntityRef] {
        guard text.contains("nuphos://") else { return [] }
        var seen = Set<EntityRef>()
        return text.matches(of: link).compactMap { match in
            let ref = EntityRef(kind: Kind(rawValue: String(match.1))!, id: String(match.2))
            return seen.insert(ref).inserted ? ref : nil
        }
    }
}

/// What an object is now, for the viewer. Missing and forbidden read the same, so a ref
/// says nothing about what the viewer may not see.
struct ResolvedEntity: Decodable, Equatable, Sendable {
    let kind: EntityRef.Kind
    let id: String
    let accessible: Bool
    var title = ""
    var status = ""
    /// A to-do's alarm while it is open, and when it was done.
    var dueAt: String?
    var doneAt: String?
    /// A Trigger's schedule in words.
    var scheduleLabel: String?
    /// A Bot rather than a Task, and the runtime a Task runs on.
    var bot: Bool?
    var agentRuntime: String?
    /// The conversation it opens in, or belongs to.
    var target: Target?

    struct Target: Decodable, Equatable, Sendable { var sessionId: String? }

    var ref: EntityRef { EntityRef(kind: kind, id: id) }

    static func unavailable(_ ref: EntityRef) -> ResolvedEntity {
        ResolvedEntity(kind: ref.kind, id: ref.id, accessible: false)
    }

    enum CodingKeys: String, CodingKey {
        case kind, id, accessible, title, status, dueAt, doneAt, scheduleLabel, bot, agentRuntime, target
    }

    init(kind: EntityRef.Kind, id: String, accessible: Bool, title: String = "", status: String = "") {
        self.kind = kind
        self.id = id
        self.accessible = accessible
        self.title = title
        self.status = status
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        kind = try values.decode(EntityRef.Kind.self, forKey: .kind)
        id = try values.decode(String.self, forKey: .id)
        accessible = try values.decode(Bool.self, forKey: .accessible)
        title = try values.decodeIfPresent(String.self, forKey: .title) ?? ""
        status = try values.decodeIfPresent(String.self, forKey: .status) ?? ""
        dueAt = try values.decodeIfPresent(String.self, forKey: .dueAt)
        doneAt = try values.decodeIfPresent(String.self, forKey: .doneAt)
        scheduleLabel = try values.decodeIfPresent(String.self, forKey: .scheduleLabel)
        bot = try values.decodeIfPresent(Bool.self, forKey: .bot)
        agentRuntime = try values.decodeIfPresent(String.self, forKey: .agentRuntime)
        target = try values.decodeIfPresent(Target.self, forKey: .target)
    }

    /// A Trigger opens in its Bot's details; one with no Bot has nowhere to open.
    var opens: Bool { accessible && (kind != .trigger || target?.sessionId != nil) }
    var done: Bool { kind == .todo && status == "done" }

    enum Tone: Sendable { case quiet, attention, success, warning }

    /// A card's second line: the object's kind, then what it is now and in which tone.
    struct Line: Equatable {
        let kind: String
        var state: String?
        var tone: Tone = .quiet
        var struck = false
    }

    func line(now: Date = .now, calendar: Calendar = .current) -> Line {
        let kind = switch self.kind {
        case .todo: String(localized: "Todo")
        case .trigger: String(localized: "Schedule")
        case .decision: String(localized: "Inbox")
        case .thread: bot == true ? String(localized: "Bot") : String(localized: "Task")
        }
        switch self.kind {
        case .todo:
            if status == "done" {
                let done = String(localized: "Done")
                return Line(kind: kind, state: Self.date(doneAt).map { "\(done) · \(Self.day($0))" } ?? done, tone: .success)
            }
            guard let due = Self.date(dueAt) else { return Line(kind: kind) }
            if due < now { return Line(kind: kind, state: "\(String(localized: "Overdue")) · \(Self.day(due))", tone: .attention) }
            return Line(kind: kind, state: Self.dueLabel(due, now: now, calendar: calendar))
        case .trigger:
            let word = switch status {
            case "active": String(localized: "Active")
            case "paused": String(localized: "Paused")
            default: String(localized: "Ended")
            }
            let state = [scheduleLabel, word].compactMap { $0 }.joined(separator: " · ")
            return Line(kind: kind, state: state, tone: status == "paused" ? .warning : .quiet)
        case .decision:
            switch status {
            case "pending": return Line(kind: kind, state: String(localized: "Needs your reply"), tone: .attention)
            case "answered": return Line(kind: kind, state: String(localized: "Answered"), tone: .success)
            case "snoozed": return Line(kind: kind, state: String(localized: "Snoozed"))
            default: return Line(kind: kind, state: String(localized: "Withdrawn"), struck: true)
            }
        case .thread:
            switch status {
            case "running": return Line(kind: kind, state: String(localized: "Running"), tone: .success)
            case "waiting": return Line(kind: kind, state: String(localized: "Waiting for you"), tone: .attention)
            case "archived": return Line(kind: kind, state: String(localized: "Archived"))
            // A Task at rest is done; a Bot at rest is simply there.
            default: return Line(kind: kind, state: bot == true ? nil : String(localized: "Done"))
            }
        }
    }

    /// "Due today, 5:00 PM", the weekday within a week ("Fri, 10:00 AM"), otherwise the date.
    private static func dueLabel(_ due: Date, now: Date, calendar: Calendar) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: due)).day ?? 0
        let time = due.formatted(date: .omitted, time: .shortened)
        if days == 0 { return String(localized: "Due today, \(time)") }
        if days < 7 { return "\(due.formatted(.dateTime.weekday(.abbreviated))), \(time)" }
        return day(due)
    }

    private static func day(_ date: Date) -> String { date.formatted(.dateTime.month(.abbreviated).day()) }

    private static func date(_ raw: String?) -> Date? {
        guard let raw else { return nil }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return iso.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }
}
