import Foundation

/// The Markdown renderer draws `![alt](url)` as the URL's text. An answer is
/// split around the https images that end a line, after an optional label such
/// as `A1`, so those can be shown as images, the way Desktop and Android already
/// show them. An image in the middle of a sentence, or in a code block, stays as written.
enum MarkdownImages {
    enum Segment: Equatable {
        case markdown(String)
        case image(URL, alt: String)
        /// A finished `nuphos-visualize` fence: the page, run in a sandboxed web view.
        case visualize(String)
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

    private static let image = try! NSRegularExpression(pattern: #"!\[([^\]\n]*)\]\((https://[^\s()]+)\)"#)

    /// `visualize` turns a finished `nuphos-visualize` fence into a page; a reply still streaming leaves it as code.
    static func segments(of text: String, visualize: Bool = false) -> [Segment] {
        let pages = visualize && text.contains("visualize")
        guard text.contains("![") || pages else { return [.markdown(text)] }
        var segments: [Segment] = []
        var lines: [Substring] = []
        var fence: Substring?
        /// The fence line that opened a page, and its lines so far; they go back to the text unless the fence closes on a valid page.
        var page: (open: Substring, language: String, code: [Substring])?

        func flush() {
            let markdown = lines.joined(separator: "\n")
            if !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                segments.append(.markdown(markdown))
            }
            lines = []
        }

        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop(while: { $0 == " " })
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
                if pages, line.count - trimmed.count < 4, Visualize.runs(language: language, code: "x") {
                    page = (line, language, [])
                    continue
                }
            } else if line.count - trimmed.count < 4, let (label, images) = trailingImages(String(line)) {
                if !label.isEmpty { lines.append(Substring(label)) }
                flush()
                segments += images
                continue
            }
            lines.append(line)
        }
        if let collected = page {
            lines.append(collected.open)
            lines += collected.code
        }
        flush()
        return segments.isEmpty ? [.markdown(text)] : segments
    }

    /// The images that end a line, and the label before them.
    private static func trailingImages(_ line: String) -> (label: String, images: [Segment])? {
        var end = line.endIndex
        var images: [Segment] = []
        for match in image.matches(in: line, range: NSRange(line.startIndex..., in: line)).reversed() {
            guard let whole = Range(match.range, in: line), line[whole.upperBound..<end].allSatisfy(\.isWhitespace),
                  let alt = Range(match.range(at: 1), in: line),
                  let src = Range(match.range(at: 2), in: line),
                  let url = URL(string: String(line[src]))
            else { break }
            images.insert(.image(url, alt: String(line[alt])), at: 0)
            end = whole.lowerBound
        }
        guard !images.isEmpty else { return nil }
        return (String(line[..<end].reversed().drop(while: \.isWhitespace).reversed()), images)
    }
}
