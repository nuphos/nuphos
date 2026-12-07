import Foundation

/// The desktop's `segmentParts`: plain tool calls and the thinking between
/// them form one run; narration and cards end it, so they stay where they
/// happened in the turn.
enum ToolRuns {
    enum Segment: Equatable {
        case part(Int)
        case run([Int])
    }

    /// Tools the desktop never renders as a row.
    static func isHidden(_ tool: ChatPart.ToolPart) -> Bool {
        tool.toolName == "skill" || tool.isQuestionCard
    }

    static func isPlainTool(_ tool: ChatPart.ToolPart) -> Bool {
        tool.kind != .plan && tool.kind != .question && tool.kind != .chart && tool.toolName != "render_artifact" && ToolCard(tool) == nil && !isHidden(tool) && ThreadReference(tool) == nil
    }

    /// Parts that render as nothing; they neither join nor split a run.
    static func isInvisible(_ part: ChatPart) -> Bool {
        switch part {
        case .stepStart: true
        case .text(let text): text.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .reasoning(let reasoning): reasoning.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .tool(let tool): isHidden(tool)
        default: false
        }
    }

    static func segments(_ parts: [ChatPart]) -> [Segment] {
        var segments: [Segment] = []
        var run: [Int] = []
        func flush() {
            if !run.isEmpty { segments.append(.run(run)) }
            run = []
        }

        for (index, part) in parts.enumerated() {
            if isInvisible(part) {
                segments.append(.part(index))
                continue
            }
            if case .tool(let tool) = part, isPlainTool(tool) {
                run.append(index)
                continue
            }
            if case .reasoning = part, !run.isEmpty, plainToolFollows(parts, after: index) {
                run.append(index)
                continue
            }
            flush()
            segments.append(.part(index))
        }
        flush()
        return segments
    }

    private static func plainToolFollows(_ parts: [ChatPart], after index: Int) -> Bool {
        for part in parts[(index + 1)...] {
            if isInvisible(part) { continue }
            if case .reasoning = part { continue }
            if case .tool(let tool) = part { return isPlainTool(tool) }
            return false
        }
        return false
    }
}

/// What `render_artifact`, `render_chart` and a Bot's `update_self` made, shown as a card in the chat as on the
/// desktop. Opening one fills the screen, the phone's side panel. A call that errored or
/// whose payload does not parse stays a tool row.
enum ToolCard: Equatable, Sendable, Identifiable {
    case artifact(id: String, title: String, kind: String, content: String)
    case chart(id: String, chart: Chart)
    case settingsChange(id: String, changes: [SettingsChange])

    /// One field a Bot changed about itself in a call.
    struct SettingsChange: Equatable, Sendable {
        enum Field: String, CaseIterable, Sendable { case name, avatar, instructions }
        var field: Field
        var from: String
        var to: String
    }

    struct Chart: Equatable, Sendable {
        var type: String
        var title: String
        var description: String?
        var xKey: String
        var series: [(key: String, label: String)]
        var rows: [[String: JSONValue]]

        static func == (a: Chart, b: Chart) -> Bool {
            a.type == b.type && a.title == b.title && a.description == b.description && a.xKey == b.xKey
                && a.series.map(\.key) == b.series.map(\.key) && a.series.map(\.label) == b.series.map(\.label) && a.rows == b.rows
        }
    }

    var id: String {
        switch self {
        case .artifact(let id, _, _, _), .chart(let id, _), .settingsChange(let id, _): id
        }
    }

    init?(_ part: ChatPart.ToolPart) {
        guard part.state != .outputError else { return nil }
        if let changes = Self.settingsChanges(part) {
            self = .settingsChange(id: part.toolCallId, changes: changes)
            return
        }
        switch part.toolName {
        case "render_artifact":
            guard let input = part.input, let title = input["title"]?.stringValue,
                  let kind = input["kind"]?.stringValue, let content = input["content"]?.stringValue else { return nil }
            self = .artifact(id: part.toolCallId, title: title, kind: kind, content: content)
        case "render_chart":
            // The tool echoes its validated input, so a chart draws before its result lands.
            guard let payload = [part.output, part.input].compactMap({ $0 }).first(where: { $0["xKey"]?.stringValue != nil }),
                  let type = payload["type"]?.stringValue, let title = payload["title"]?.stringValue,
                  let xKey = payload["xKey"]?.stringValue else { return nil }
            let series = (payload["series"]?.arrayValue ?? []).compactMap { entry -> (key: String, label: String)? in
                guard let key = entry["key"]?.stringValue else { return nil }
                return (key, entry["label"]?.stringValue ?? key)
            }
            let rows = (payload["data"]?.arrayValue ?? []).compactMap(\.objectValue)
            guard !series.isEmpty, !rows.isEmpty else { return nil }
            self = .chart(id: part.toolCallId, chart: Chart(type: type, title: title, description: payload["description"]?.stringValue,
                                                            xKey: xKey, series: series, rows: rows))
        default:
            return nil
        }
    }

    /// The result arrives as an object, as JSON text, or as MCP text content.
    private static func result(_ output: JSONValue?) -> JSONValue? {
        switch output {
        case .string(let text): (try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))).flatMap { result($0) }
        case .array(let items):
            items.first { $0["type"]?.stringValue == "text" }.flatMap { $0["text"] }.flatMap { result($0) }
        default: output
        }
    }

    private static func isUpdateSelf(_ name: String) -> Bool {
        name == "update_self" || name.hasSuffix("__update_self") || name.hasSuffix(": update_self")
    }

    /// What a Bot changed about itself in this call, field by field; nil when the call changed nothing.
    private static func settingsChanges(_ part: ChatPart.ToolPart) -> [SettingsChange]? {
        guard part.state == .outputAvailable, isUpdateSelf(part.toolName),
              let changes = result(part.output)?["changes"]?.objectValue else { return nil }
        let list = SettingsChange.Field.allCases.compactMap { field -> SettingsChange? in
            guard let from = changes[field.rawValue]?["from"]?.stringValue, let to = changes[field.rawValue]?["to"]?.stringValue else { return nil }
            return SettingsChange(field: field, from: from, to: to)
        }
        return list.isEmpty ? nil : list
    }
}
