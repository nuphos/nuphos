import Foundation

/// Local CarPlay history. Look up names and faces in today's authorized list,
/// never in stored call events. Do not store transcripts, names or audio here.
struct CarVoiceHistory {
    typealias Scope = CarVoiceFlow.Scope
    typealias Target = CarVoiceFlow.Target
    struct Row: Equatable {
        let target: Target
        let connectedAt: Date
    }
    private struct Entry: Codable {
        let bot: String
        let at: Date
    }
    private let defaults: UserDefaults
    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    static func clear(in defaults: UserDefaults = .standard) {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("carplay.connected.v1.") {
            defaults.removeObject(forKey: key)
        }
    }

    private func key(_ scope: Scope) -> String {
        "carplay.connected.v1.\(scope.user.utf8.count).\(scope.user).\(scope.team)"
    }

    private func entries(_ scope: Scope) -> [Entry] {
        guard let data = defaults.data(forKey: key(scope)),
              let entries = try? JSONDecoder().decode([Entry].self, from: data) else { return [] }
        return entries
    }

    func record(_ attempt: CarVoiceFlow.Attempt, startedAt: Date?) {
        guard let startedAt, !attempt.target.bot.isEmpty else { return }
        var next = entries(attempt.scope)
        next.removeAll { $0.bot == attempt.target.bot }
        next.insert(Entry(bot: attempt.target.bot, at: startedAt), at: 0)
        if let data = try? JSONEncoder().encode(Array(next.prefix(50))) {
            defaults.set(data, forKey: key(attempt.scope))
        }
    }

    func rows(_ scope: Scope?, targets: [Target]) -> [Row] {
        guard let scope, !targets.isEmpty else { return [] }
        let byID = Dictionary(targets.map { ($0.bot, $0) }, uniquingKeysWith: { a, _ in a })
        return entries(scope).compactMap { entry in
            guard let target = byID[entry.bot] else { return nil }
            return Row(target: target, connectedAt: entry.at)
        }
    }

    static func label(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let fmt = DateFormatter()
        fmt.locale = .autoupdatingCurrent
        fmt.calendar = calendar
        fmt.timeZone = calendar.timeZone
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date),
                                           to: calendar.startOfDay(for: now)).day ?? -1
        switch days {
        case 0: fmt.timeStyle = .short
        case 1: return String(localized: "Yesterday")
        case 2...6: fmt.dateFormat = "EEEE"
        default: fmt.setLocalizedDateFormatFromTemplate(calendar.isDate(date, equalTo: now, toGranularity: .year) ? "Md" : "yMd")
        }
        return fmt.string(from: date)
    }
}

enum CarVoiceDirectory: Equatable {
    case loading, loggedOut, noBots, noHistory, unavailable(String), failed(String), ready
    var title: String {
        switch self {
        case .loading: return String(localized: "Loading Bots…")
        case .loggedOut: return String(localized: "Signed out")
        case .noBots: return String(localized: "No Bots to call")
        case .noHistory: return String(localized: "No recent calls")
        case .unavailable(let title): return title
        case .failed: return String(localized: "Couldn’t load Bots")
        case .ready: return ""
        }
    }
    var subtitle: String? {
        switch self {
        case .loggedOut: return String(localized: "When parked, sign in to Nuphos on iPhone.")
        case .noBots: return String(localized: "When parked, check your team on iPhone.")
        case .noHistory: return String(localized: "Choose Bots to start a call.")
        case .failed(let detail): return detail
        default: return nil
        }
    }
    var retryable: Bool {
        if case .failed = self { return true }
        return false
    }
    func forRecents(empty: Bool) -> Self {
        self == .ready && empty ? .noHistory : self
    }
}
