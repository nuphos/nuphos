/// The chat's Markdown parsers (cmark's strikethrough extension and
/// Foundation's `AttributedString`) both strike text between two single `~`,
/// so `~/a and~/b` lost its tildes and drew `/a and` struck through. Only `~~`
/// means strikethrough here, as on Desktop: each lone `~` gets a backslash
/// before it is parsed. Text the parser takes literally keeps its tildes as
/// written, since a backslash would show there: fenced and indented code,
/// code spans, `<scheme:…>` autolinks, bare URLs, and the math the renderer
/// lifts out before parsing (`$$…$$`, `\[…\]`, `\(…\)`).
nonisolated enum SingleTilde {
    static func escaped(_ markdown: String) -> String {
        guard markdown.contains("~") else { return markdown }
        var escaper = SingleTildeEscaper(markdown)
        return escaper.run()
    }
}

private nonisolated struct SingleTildeEscaper {
    private let text: [Unicode.Scalar]
    private var output = String.UnicodeScalarView()
    /// The open fence's character and length, while inside one: a fence
    /// closes only at a run of the same character at least as long.
    private var fence: (mark: Unicode.Scalar, length: Int)?
    private var inIndentedCode = false
    private var previousLineBlank = true
    /// Inside a list, an indented line continues an item rather than opening
    /// a code block.
    private var inList = false

    init(_ markdown: String) {
        text = Array(markdown.unicodeScalars)
    }

    mutating func run() -> String {
        var index = 0
        while index < text.count {
            let end = lineEnd(from: index)
            if takesVerbatim(line: index ..< end) {
                let next = min(end + 1, text.count)
                output.append(contentsOf: text[index ..< next])
                index = next
            } else {
                index = escapeInline(from: index)
            }
        }
        return String(output)
    }

    // MARK: Blocks

    /// Whether the line is code, copied as written. Updates the block state.
    private mutating func takesVerbatim(line: Range<Int>) -> Bool {
        let blank = isBlank(line)
        defer { previousLineBlank = blank }
        if let open = fence {
            if closes(open, line: line) { fence = nil }
            return true
        }
        if let opened = fenceOpening(line) {
            fence = opened
            inIndentedCode = false
            return true
        }
        let indent = indentWidth(line)
        if inIndentedCode {
            if blank || indent >= 4 { return true }
            inIndentedCode = false
        } else if !blank, indent >= 4, previousLineBlank, !inList {
            inIndentedCode = true
            return true
        }
        if !blank {
            if isListItem(line) {
                inList = true
            } else if previousLineBlank, indent < 2 {
                inList = false
            }
        }
        return false
    }

    /// A run of three or more backticks or tildes after the line's
    /// indentation and container markers; a backtick fence's info string
    /// holds no backtick.
    private func fenceOpening(_ line: Range<Int>) -> (mark: Unicode.Scalar, length: Int)? {
        let start = contentStart(line, skippingMarkers: true)
        guard start < line.upperBound, text[start] == "`" || text[start] == "~" else { return nil }
        let mark = text[start]
        let end = runEnd(from: start, limit: line.upperBound)
        guard end - start >= 3 else { return nil }
        if mark == "`", text[end ..< line.upperBound].contains("`") { return nil }
        return (mark, end - start)
    }

    private func closes(_ open: (mark: Unicode.Scalar, length: Int), line: Range<Int>) -> Bool {
        let start = contentStart(line, skippingMarkers: false)
        guard start < line.upperBound, text[start] == open.mark else { return false }
        let end = runEnd(from: start, limit: line.upperBound)
        return end - start >= open.length && text[end ..< line.upperBound].allSatisfy(Self.isSpace)
    }

    private func isListItem(_ line: Range<Int>) -> Bool {
        let start = contentStart(line, skippingMarkers: false)
        return markerEnd(at: start, limit: line.upperBound) != nil
    }

    /// The offset past the line's indentation and quote markers, and past
    /// list markers too when `skippingMarkers`.
    private func contentStart(_ line: Range<Int>, skippingMarkers: Bool) -> Int {
        var index = line.lowerBound
        while index < line.upperBound {
            if text[index] == " " || text[index] == "\t" || text[index] == ">" {
                index += 1
            } else if skippingMarkers, let end = markerEnd(at: index, limit: line.upperBound) {
                index = end
            } else {
                break
            }
        }
        return index
    }

    /// The end of a bullet (`-`, `*`, `+`) or ordinal (`1.`, `1)`) at
    /// `index` followed by a space, or nil when none starts there.
    private func markerEnd(at index: Int, limit: Int) -> Int? {
        guard index < limit else { return nil }
        var end = index
        if text[index] == "-" || text[index] == "*" || text[index] == "+" {
            end += 1
        } else {
            while end < limit, ("0" ... "9").contains(text[end]) { end += 1 }
            guard end > index, end < limit, text[end] == "." || text[end] == ")" else { return nil }
            end += 1
        }
        guard end < limit, text[end] == " " || text[end] == "\t" else { return nil }
        return end
    }

    private func indentWidth(_ line: Range<Int>) -> Int {
        var width = 0
        for scalar in text[line] {
            switch scalar {
            case " ": width += 1
            case "\t": width += 4 - width % 4
            default: return width
            }
        }
        return width
    }

    private func isBlank(_ line: Range<Int>) -> Bool {
        text[line].allSatisfy(Self.isSpace)
    }

    // MARK: Inline

    /// Copies from `start` through the end of its line, escaping each lone
    /// `~`, and returns where the next line starts. A code span or math may
    /// carry the copy past a line break.
    private mutating func escapeInline(from start: Int) -> Int {
        var index = start
        while index < text.count {
            let scalar = text[index]
            var end = index + 1
            switch scalar {
            case "\n":
                output.append(scalar)
                return end
            case "\\":
                if let math = mathEnd(at: index) {
                    end = math
                } else if end < text.count, text[end] != "\n" {
                    // An escape pair, `\~` among them, stays as written.
                    end += 1
                }
            case "$":
                end = mathEnd(at: index) ?? end
            case "`":
                end = codeSpanEnd(at: index)
            case "<":
                end = autolinkEnd(at: index) ?? end
            case "h", "w", "f":
                end = bareURLEnd(at: index) ?? end
            case "~":
                end = runEnd(from: index, limit: text.count)
                if end - index == 1 { output.append("\\") }
            default:
                break
            }
            output.append(contentsOf: text[index ..< end])
            index = end
        }
        return index
    }

    /// The end of the math that opens at `index`, matched as the renderer's
    /// own scanner does: `$$…$$`, `\\[…\\]`, `\\(…\\)` and `\[…\]` across
    /// lines, `\(…\)` within one line and without a backtick.
    private func mathEnd(at index: Int) -> Int? {
        func closer(_ needle: [Unicode.Scalar], from start: Int) -> Int? {
            guard needle.count <= text.count else { return nil }
            var at = start
            while at + needle.count <= text.count {
                if text[at ..< at + needle.count].elementsEqual(needle) { return at + needle.count }
                at += 1
            }
            return nil
        }
        func next(_ offset: Int) -> Unicode.Scalar? {
            index + offset < text.count ? text[index + offset] : nil
        }
        switch (text[index], next(1), next(2)) {
        case ("$", "$", _):
            return closer(["$", "$"], from: index + 2)
        case ("\\", "\\", "["):
            return closer(["\\", "\\", "]"], from: index + 3)
        case ("\\", "\\", "("):
            return closer(["\\", "\\", ")"], from: index + 3)
        case ("\\", "[", _):
            return closer(["\\", "]"], from: index + 2)
        case ("\\", "(", _):
            var at = index + 2
            while at + 1 < text.count, text[at] != "\n", text[at] != "`" {
                if text[at] == "\\", text[at + 1] == ")" { return at + 2 }
                at += 1
            }
            return nil
        default:
            return nil
        }
    }

    /// The end of the code span a backtick run at `index` opens: the next run
    /// of the same length within the paragraph. Unmatched, the run is literal
    /// backticks and ends where it does.
    private func codeSpanEnd(at index: Int) -> Int {
        let opener = runEnd(from: index, limit: text.count)
        var at = opener
        while at < text.count {
            if text[at] == "\n" {
                let next = lineEnd(from: at + 1)
                if at + 1 >= text.count || isBlank(at + 1 ..< next) || fenceOpening(at + 1 ..< next) != nil {
                    break
                }
                at += 1
            } else if text[at] == "`" {
                let end = runEnd(from: at, limit: text.count)
                if end - at == opener - index { return end }
                at = end
            } else {
                at += 1
            }
        }
        return opener
    }

    /// The end of a `<scheme:…>` autolink at `index`, inside which a
    /// backslash is not an escape.
    private func autolinkEnd(at index: Int) -> Int? {
        var at = index + 1
        while at < text.count, text[at].isASCII, text[at].properties.isAlphabetic || ("0" ... "9").contains(text[at])
            || text[at] == "+" || text[at] == "." || text[at] == "-" {
            at += 1
        }
        guard at - index - 1 >= 2, at < text.count, text[at] == ":" else { return nil }
        while at < text.count, text[at] != ">" {
            if text[at] == "<" || Self.isSpace(text[at]) || text[at] == "\n" { return nil }
            at += 1
        }
        return at < text.count ? at + 1 : nil
    }

    /// The end of a bare `http://`, `https://`, `ftp://` or `www.` URL at
    /// `index`, which GFM links up to the next space; a backslash in it would
    /// stay in the link. As in cmark's autolink extension, a scheme URL links
    /// after anything but an ASCII letter, CJK text and full-width punctuation
    /// included, and a `www.` URL only after a space, a line start or `*_~(`.
    private func bareURLEnd(at index: Int) -> Int? {
        let before = index > 0 ? text[index - 1] : nil
        let rest = String(String.UnicodeScalarView(text[index ..< min(index + 8, text.count)])).lowercased()
        if rest.hasPrefix("http://") || rest.hasPrefix("https://") || rest.hasPrefix("ftp://") {
            if let before, before.isASCII, before.properties.isAlphabetic { return nil }
        } else if rest.hasPrefix("www.") {
            if let before, !(Self.isSpace(before) || before == "\n" || "*_~(".unicodeScalars.contains(before)) {
                return nil
            }
        } else {
            return nil
        }
        var at = index
        while at < text.count, !Self.isSpace(text[at]), text[at] != "\n", text[at] != "<" {
            at += 1
        }
        return at
    }

    // MARK: Scanning

    private func lineEnd(from start: Int) -> Int {
        var at = start
        while at < text.count, text[at] != "\n" { at += 1 }
        return at
    }

    private func runEnd(from start: Int, limit: Int) -> Int {
        var at = start
        while at < limit, text[at] == text[start] { at += 1 }
        return at
    }

    private static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        scalar == " " || scalar == "\t" || scalar == "\r"
    }
}
