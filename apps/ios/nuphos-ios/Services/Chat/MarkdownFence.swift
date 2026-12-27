import Foundation

/// A ``` or ~~~ block. It ends at a line of the same character, at least as
/// long, with nothing after it.
struct MarkdownFence {
    private let mark: Character
    private let length: Int

    /// The fence `line` opens, if it does.
    init?(opening line: Substring) {
        let trimmed = line.drop(while: { $0 == " " })
        guard let mark = trimmed.first, mark == "`" || mark == "~" else { return nil }
        let length = trimmed.prefix(while: { $0 == mark }).count
        // Backticks later on the line make it an inline span.
        guard length >= 3, mark == "~" || !trimmed.dropFirst(length).contains(mark) else { return nil }
        self.mark = mark
        self.length = length
    }

    func isClosed(by line: Substring) -> Bool {
        let trimmed = line.drop(while: { $0 == " " })
        let run = trimmed.prefix(while: { $0 == mark }).count
        return run >= length && trimmed.dropFirst(run).allSatisfy(\.isWhitespace)
    }
}
