import Foundation

/// An AI tool connected to the account over MCP, as `GET /auth/mcp-connections` lists it.
struct ConnectedTool: Decodable, Identifiable, Equatable {
    let id: String
    /// The name the tool gave itself.
    let name: String?
    /// Where it signs in from; nil when unknown or `local`.
    let host: String?
    /// It runs on a computer.
    let local: Bool
    /// Nil when it connected before the date was recorded.
    let connectedAt: String?
    let lastUsedAt: String
}

/// The rows Desktop's `connectedToolsPresentation.ts` shows.
enum ConnectedTools {
    struct Row: Identifiable, Equatable {
        let id: String
        let name: String
        let place: String?
        /// Nil when the date is not known.
        let connected: String?
        var lastUsed: String

        /// What a person can tell two rows apart by.
        fileprivate var text: [String?] { [name, place, connected, lastUsed] }
    }

    /// Most recently used first. A tool names itself and may be listed more than
    /// once, so rows that would read the same say more: the time next to the same
    /// connected day, then the exact time each was last used.
    static func rows(_ tools: [ConnectedTool], now: Date = .now) -> [Row] {
        let tools = tools.sorted { $0.lastUsedAt > $1.lastUsedAt }
        let days: [[String?]] = tools.map { [name($0), $0.connectedAt.map { dateText($0, now: now) }] }
        let rows = zip(tools, days).map { tool, day in
            let sameDay = days.count(where: { $0 == day }) > 1
            return Row(
                id: tool.id, name: name(tool),
                place: tool.local ? String(localized: "Runs on a computer") : tool.host,
                connected: tool.connectedAt.map { dateText($0, withTime: sameDay, now: now) },
                lastUsed: relativeText(tool.lastUsedAt, now: now))
        }
        return zip(tools, rows).map { tool, row in
            guard rows.count(where: { $0.text == row.text }) > 1 else { return row }
            var row = row
            row.lastUsed = dateText(tool.lastUsedAt, withTime: true, now: now)
            return row
        }
    }

    /// Shown under the name: when it connected and was last used.
    static func activity(_ row: Row) -> [String] {
        [
            row.connected.map { String(localized: "Connected \($0)") } ?? String(localized: "Connection date unknown"),
            String(localized: "Last used \(row.lastUsed)"),
        ]
    }

    /// What disconnecting the tool does.
    static func disconnectMessage(_ row: Row) -> String {
        let effect = if let connected = row.connected {
            String(localized: "Connected \(connected), last used \(row.lastUsed). It has to sign in again before it can use your account. Your devices and other AI tools aren’t affected.")
        } else {
            String(localized: "Last used \(row.lastUsed). It has to sign in again before it can use your account. Your devices and other AI tools aren’t affected.")
        }
        return effect + "\n\n" + String(localized: "Tasks it already started keep running, and webhooks it created stay.")
    }

    private static func name(_ tool: ConnectedTool) -> String {
        let name = tool.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? String(localized: "Unnamed tool") : name
    }

    /// The language the rest of the line is shown in; English in tests.
    private static var locale: Locale { Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en") }

    private static func parse(_ raw: String) -> Date? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return iso.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }

    private static func dateText(_ raw: String, withTime: Bool = false, now: Date) -> String {
        guard let date = parse(raw) else { return raw }
        var style = Date.FormatStyle(locale: locale).month(.abbreviated).day()
        if !Calendar.current.isDate(date, equalTo: now, toGranularity: .year) { style = style.year() }
        if withTime { style = style.hour().minute() }
        return date.formatted(style)
    }

    private static func relativeText(_ raw: String, now: Date) -> String {
        guard let date = parse(raw) else { return raw }
        let relative = RelativeDateTimeFormatter()
        relative.locale = locale
        return relative.localizedString(for: min(date, now), relativeTo: now)
    }
}
