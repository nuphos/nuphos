import Foundation

/// The Markdown renderer draws `![alt](url)` as the URL's text. An answer is
/// split around the https images on a line, `![alt](url)`, a linked one, or an
/// `<img src="url">` tag, so those can be shown as images, the way Desktop and
/// Android already show them. The text around an image stays Markdown. Inside a
/// table the images follow the table. An image in a code block stays as written.
enum MarkdownImages {
    enum Segment: Equatable {
        case markdown(String)
        case image(URL, alt: String)
        /// A finished `nuphos-visualize` fence: the page, run in a sandboxed web view.
        case visualize(String)
        /// A finished `mermaid` fence: rendered in an offline sandboxed web view.
        case mermaid(String)
    }

    /// The transfer group an agent cites as `![caption](https://nuphos.ai/_reply-images/<groupId>)`:
    /// a file it sent, shown with the viewer's own access, as Desktop's `ReplyImage` does.
    static func replyGroupId(_ url: URL) -> String? {
        guard url.scheme == "https", url.host == "nuphos.ai", url.pathComponents.count == 3,
              url.pathComponents[1] == "_reply-images" else { return nil }
        let id = url.pathComponents[2]
        return id.count == 24 && id.allSatisfy(\.isHexDigit) ? id : nil
    }

    /// Whether `text` cites `groupId`, so its files already show there and not again as a card.
    static func cites(_ text: String, groupId: String) -> Bool {
        text.contains("https://nuphos.ai/_reply-images/\(groupId)")
    }

    private static let markdownImage = #"!\[([^\]\n]*)\]\((https://[^\s()]+)\)"#
    /// An image, one wrapped in a link, or an `<img>` tag.
    private static let token = try! NSRegularExpression(pattern: #"\[\#(markdownImage)\]\([^)\s]*\)|\#(markdownImage)|<img\b[^>\n]*>"#)
    private static let markdownParts = try! NSRegularExpression(pattern: markdownImage)
    private static let tagSource = try! NSRegularExpression(pattern: #"\bsrc\s*=\s*["'](https://[^"'\s]+)["']"#)
    private static let tagAlt = try! NSRegularExpression(pattern: #"\balt\s*=\s*"([^"]*)""#)
    private static let codeSpan = try! NSRegularExpression(pattern: #"`[^`\n]*`"#)

    /// `visualize` turns a finished `nuphos-visualize` fence into a page; a reply still streaming leaves it as code.
    static func segments(of text: String, visualize: Bool = false) -> [Segment] {
        let pages = visualize && (text.contains("visualize") || text.localizedCaseInsensitiveContains("mermaid"))
        guard text.contains("![") || text.contains("<img") || pages else { return [.markdown(text)] }
        var segments: [Segment] = []
        var lines: [Substring] = []
        var fence: Substring?
        /// The fence line that opened a page, and its lines so far; they go back to the text unless the fence closes on a valid page.
        var page: (open: Substring, language: String, code: [Substring])?
        /// The images of the table being read, shown once it ends.
        var tableImages: [Segment] = []

        func flush() {
            let markdown = lines.joined(separator: "\n")
            if !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                segments.append(.markdown(markdown))
            }
            lines = []
        }

        func endTable() {
            guard !tableImages.isEmpty else { return }
            flush()
            segments += tableImages
            tableImages = []
        }

        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop(while: { $0 == " " })
            if fence != nil || !trimmed.hasPrefix("|") { endTable() }
            if let open = fence {
                if trimmed.hasPrefix(open) {
                    fence = nil
                    if let collected = page {
                        page = nil
                        let code = collected.code.joined(separator: "\n")
                        if Visualize.runs(language: collected.language, code: code) {
                            flush()
                            segments.append(.visualize(code))
                            continue
                        }
                        if Mermaid.runs(language: collected.language, code: code) {
                            flush()
                            segments.append(.mermaid(code))
                            continue
                        }
                        lines.append(collected.open)
                        lines += collected.code
                    }
                } else if page != nil {
                    page?.code.append(line)
                    continue
                }
            } else if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fence = trimmed.prefix(3)
                let language = String(trimmed.drop(while: { $0 == "`" || $0 == "~" }))
                if pages, line.count - trimmed.count < 4, Visualize.runs(language: language, code: "x") || Mermaid.runs(language: language, code: "x") {
                    page = (line, language, [])
                    continue
                }
            } else if line.count - trimmed.count < 4, let pieces = split(String(line)) {
                if trimmed.hasPrefix("|") {
                    // A cell cannot hold a view: the cell keeps the alt text, the image comes after the table.
                    lines.append(Substring(pieces.map { piece -> String in
                        switch piece {
                        case .text(let text): return text
                        case .image(let url, let alt):
                            tableImages.append(.image(url, alt: alt))
                            return alt
                        }
                    }.joined(separator: " ")))
                    continue
                }
                for piece in pieces {
                    switch piece {
                    case .text(let text): lines.append(Substring(text))
                    case .image(let url, let alt):
                        flush()
                        segments.append(.image(url, alt: alt))
                    }
                }
                continue
            }
            lines.append(line)
        }
        if let collected = page {
            lines.append(collected.open)
            lines += collected.code
        }
        endTable()
        flush()
        return segments.isEmpty ? [.markdown(text)] : segments
    }

    private enum Piece { case text(String), image(URL, alt: String) }

    /// A line cut around its images, with the text between them trimmed; nil when it has none.
    private static func split(_ line: String) -> [Piece]? {
        let whole = NSRange(line.startIndex..., in: line)
        let code = codeSpan.matches(in: line, range: whole).map(\.range)
        var pieces: [Piece] = []
        var from = line.startIndex
        for match in token.matches(in: line, range: whole) where !code.contains(where: { NSIntersectionRange($0, match.range).length > 0 }) {
            guard let range = Range(match.range, in: line), let (url, alt) = parse(String(line[range])) else { continue }
            pieces.append(.text(String(line[from..<range.lowerBound]).trimmingCharacters(in: .whitespaces)))
            pieces.append(.image(url, alt: alt))
            from = range.upperBound
        }
        guard !pieces.isEmpty else { return nil }
        pieces.append(.text(String(line[from...]).trimmingCharacters(in: .whitespaces)))
        return pieces.filter { if case .text(let text) = $0 { return !text.isEmpty }; return true }
    }

    /// The https source and the alt text of an image token, whichever of the three forms it is.
    private static func parse(_ token: String) -> (URL, String)? {
        let all = NSRange(token.startIndex..., in: token)
        func group(_ match: NSTextCheckingResult, _ index: Int) -> String? {
            Range(match.range(at: index), in: token).map { String(token[$0]) }
        }
        if token.hasPrefix("<") {
            guard let src = tagSource.firstMatch(in: token, range: all), let url = group(src, 1).flatMap({ URL(string: $0) }) else { return nil }
            return (url, tagAlt.firstMatch(in: token, range: all).flatMap { group($0, 1) } ?? "")
        }
        guard let parts = markdownParts.firstMatch(in: token, range: all),
              let url = group(parts, 2).flatMap({ URL(string: $0) }) else { return nil }
        return (url, group(parts, 1) ?? "")
    }
}
