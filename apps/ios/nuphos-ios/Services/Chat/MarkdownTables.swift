import Foundation

/// A chat message split around its tables, which leave the bubble and take the
/// whole reading width while the words before and after stay in bubbles.
enum MarkdownTables {
    enum Block: Equatable {
        case text(String)
        case table(String)
    }

    static func blocks(of text: String) -> [Block] {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        var blocks: [Block] = []
        var pending: [Substring] = []
        var fence: Substring?
        var index = 0

        func flush() {
            let joined = pending.joined(separator: "\n").trimmingCharacters(in: .newlines)
            if !joined.trimmingCharacters(in: .whitespaces).isEmpty { blocks.append(.text(joined)) }
            pending = []
        }

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.drop(while: { $0 == " " })
            if let open = fence {
                if trimmed.hasPrefix(open) { fence = nil }
            } else if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fence = trimmed.prefix(3)
            } else if index + 1 < lines.count, isRow(line), isDelimiter(lines[index + 1]),
                      cells(line).count == cells(lines[index + 1]).count {
                var end = index + 2
                while end < lines.count, isRow(lines[end]) { end += 1 }
                flush()
                blocks.append(.table(lines[index..<end].joined(separator: "\n")))
                index = end
                continue
            }
            pending.append(line)
            index += 1
        }
        flush()
        return blocks
    }

    /// Indented four or more, a line is code.
    private static func isRow(_ line: Substring) -> Bool {
        line.prefix(while: { $0 == " " }).count < 4 && line.contains("|")
    }

    private static func isDelimiter(_ line: Substring) -> Bool {
        isRow(line) && cells(line).allSatisfy { cell in
            var dashes = Substring(cell)
            if dashes.first == ":" { dashes = dashes.dropFirst() }
            if dashes.last == ":" { dashes = dashes.dropLast() }
            return !dashes.isEmpty && dashes.allSatisfy { $0 == "-" }
        }
    }

    private static func cells(_ line: Substring) -> [String] {
        var row = line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\\|", with: "")
        if row.hasPrefix("|") { row.removeFirst() }
        if row.hasSuffix("|") { row.removeLast() }
        return row.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    }
}
