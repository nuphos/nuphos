import Foundation

/// What the commands still running have printed, from the run's
/// `tool-output-delta` frames, as Desktop's `liveToolOutput` keeps it. Never
/// stored: a command's text goes once it finishes or exits.
struct LiveToolOutput: Equatable {
    /// One stream's newest text. Its length is kept beside it, so a long output
    /// is not counted again for each frame.
    private struct Printed: Equatable {
        private(set) var text = ""
        private var length = 0

        mutating func add(_ delta: String, replace: Bool) {
            if replace { self = Printed() }
            text += delta
            length += delta.utf16.count
            guard length > LiveToolOutput.maxLength else { return }
            var cut = text.utf16.index(text.startIndex, offsetBy: length - LiveToolOutput.maxLength)
            length = LiveToolOutput.maxLength
            // Never half a character: the rest of one cut through goes too.
            if UTF16.isTrailSurrogate(text.utf16[cut]) {
                cut = text.utf16.index(after: cut)
                length -= 1
            }
            text.removeSubrange(..<cut)
        }
    }

    private struct Streams: Equatable {
        var stdout = Printed()
        var stderr = Printed()
    }

    /// The most kept of each stream, in UTF-16 units as Desktop counts them.
    private static let maxLength = 100_000

    private var tools: [String: Streams] = [:]

    func text(_ toolCallId: String) -> String {
        guard let held = tools[toolCallId] else { return "" }
        return [held.stdout.text, held.stderr.text].filter { !$0.isEmpty }.joined(separator: "\n")
    }

    /// Adds one frame's text. A replay's placeholder for text the server no
    /// longer holds names no command, and adds nothing.
    mutating func receive(_ frame: JSONValue) {
        guard let id = frame["toolCallId"]?.stringValue, !id.isEmpty,
              let delta = frame["delta"]?.stringValue, !delta.isEmpty else { return }
        let stream: WritableKeyPath<Streams, Printed>
        switch frame["stream"]?.stringValue {
        case "stdout": stream = \.stdout
        case "stderr": stream = \.stderr
        default: return
        }
        tools[id, default: Streams()][keyPath: stream].add(delta, replace: frame["replace"]?.boolValue == true)
    }

    mutating func finish(_ toolCallId: String) { tools[toolCallId] = nil }

    /// Drops the commands a runtime reading says are over.
    mutating func prune(_ snapshot: JSONValue) {
        guard !tools.isEmpty else { return }
        let terminals = (snapshot["tools"]?.arrayValue ?? []).compactMap { tool in
            tool["id"]?.stringValue.map { (id: $0, status: tool["terminal"]?["status"]?.stringValue) }
        }
        if snapshot["state"]?.stringValue == "idle", !terminals.contains(where: { $0.status == "running" }) {
            tools = [:]
            return
        }
        for terminal in terminals where terminal.status == "exited" { tools[terminal.id] = nil }
    }
}
