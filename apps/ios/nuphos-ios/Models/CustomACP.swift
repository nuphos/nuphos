import Foundation

/// The program a computer's owner sets as its Custom ACP runtime (Desktop's `CustomAgentDialog`).
/// It lives only as long as the form: what is saved is never returned, so there is nothing to edit.
struct CustomACP {
    struct Variable: Identifiable {
        let id = UUID()
        var name = ""
        var value = ""
        var isEmpty: Bool { trimmedName.isEmpty && value.isEmpty }
        var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
        var isValid: Bool { trimmedName.wholeMatch(of: /[A-Za-z_][A-Za-z0-9_]{0,127}/) != nil }
    }

    var name = ""
    var command = ""
    var arguments = ""
    /// Always ends with an empty row, where the next variable goes.
    var env = [Variable()]

    /// Only its owner, on a computer where they turned it on, and one per computer.
    static func offered(on device: AgentDevice, existing: [RuntimeInstance]) -> Bool {
        device.customAgentRemote == true && device.access == "owner" && !existing.contains { $0.provider == .custom }
    }

    private var trimmedCommand: String { command.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    var envProblem: Bool { env.contains { !$0.isEmpty && !$0.isValid } }
    /// Whether the command is a full path is the computer's to say: one on Windows starts with a drive.
    var complete: Bool { !trimmedCommand.isEmpty && trimmedName.count <= 100 && !envProblem }

    /// Takes `NAME=value` lines typed or pasted as a name apart, so each value lands in a hidden field.
    /// Answers the row to type in next.
    mutating func settle() -> Variable.ID? {
        var next: Variable.ID?
        if let index = env.firstIndex(where: { $0.name.contains { $0 == "=" || $0.isNewline } }) {
            var rows = env[index].name.split(whereSeparator: \.isNewline).map { line in
                let parts = line.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                return Variable(name: String(parts[0]), value: parts.count > 1 ? String(parts[1]) : "")
            }
            if rows.isEmpty { rows = [Variable()] }
            if rows.last?.value.isEmpty == true { rows[rows.count - 1].value = env[index].value }
            env.replaceSubrange(index...index, with: rows)
            next = rows.last?.id
        }
        if env.last?.isEmpty != true { env.append(Variable()) }
        return next
    }

    func body(teamId: String) -> JSONValue {
        var body: [String: JSONValue] = [
            "teamId": .string(teamId),
            "command": .string(trimmedCommand),
            "args": .array(arguments.split(whereSeparator: \.isNewline).map(String.init)
                .filter { !$0.allSatisfy(\.isWhitespace) }.map(JSONValue.string)),
            "env": .object(Dictionary(env.filter { !$0.isEmpty }.map { ($0.trimmedName, .string($0.value)) }) { $1 }),
        ]
        if !trimmedName.isEmpty { body["label"] = .string(trimmedName) }
        return .object(body)
    }
}
