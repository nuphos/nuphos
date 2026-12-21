import Foundation

/// What Read aloud says for a reply (#6007): its Markdown as plain speakable
/// text, and the one language it is read in. Pure, so `tests/ReadAloudTextTests.swift`
/// checks it without a simulator.
enum ReadAloudText {
    /// A reply longer than this is cut, and the listener is told the rest is on screen.
    static let maxCharacters = 5_000
    /// Each utterance holds at most about this much, ending on a sentence where it can.
    static let chunkCharacters = 1_000

    struct Speech: Equatable {
        /// What to say, in order; empty when nothing in the reply can be read.
        var chunks: [String]
        /// A BCP 47 tag such as `ja-JP`, `zh-TW` or `en-US`.
        var language: String
        /// The reply was longer than `maxCharacters`.
        var truncated: Bool
    }

    /// The reply ready to speak. `preferredLanguages` is `Locale.preferredLanguages`,
    /// used only to pick Traditional or Simplified Chinese and an English region.
    static func speech(from markdown: String, preferredLanguages: [String] = Locale.preferredLanguages) -> Speech {
        let plain = speakable(markdown)
        let language = language(of: plain, preferredLanguages: preferredLanguages)
        let cues = Cues(language: language)
        var text = plain
            .replacingOccurrences(of: Marker.code, with: cues.code)
            .replacingOccurrences(of: Marker.table, with: cues.table)
            .replacingOccurrences(of: Marker.link, with: cues.link)
            .replacingOccurrences(of: Marker.inlineCode, with: cues.inlineCode)
        var truncated = false
        if text.count > maxCharacters {
            text = String(cut(text, at: maxCharacters)) + "\n" + cues.truncated
            truncated = true
        }
        return Speech(chunks: chunks(of: text), language: language, truncated: truncated)
    }

    // MARK: - Markdown to speakable text

    /// Placeholders the cues replace once the language is known; private-use
    /// characters, so they never count as letters of any script.
    enum Marker {
        static let code = "\u{E000}"
        static let table = "\u{E001}"
        static let link = "\u{E002}"
        static let inlineCode = "\u{E003}"
    }

    /// Inline code longer than this is read as one cue word instead of its
    /// characters, as Desktop does.
    static let maxInlineCodeCharacters = 40

    /// Markdown marks dropped, links read as their text, images left out, bare
    /// URLs, long inline code, code blocks and tables reduced to one marker
    /// each, emoji removed.
    /// Paragraphs are separated by a newline.
    static func speakable(_ markdown: String) -> String {
        var paragraphs: [String] = []
        var current: [String] = []
        var fence: String?
        var inTable = false

        func flush() {
            let joined = current.joined(separator: " ").trimmingCharacters(in: .whitespaces)
            if !joined.isEmpty { paragraphs.append(joined) }
            current = []
        }

        for raw in markdown.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if let open = fence {
                if line.hasPrefix(open) { fence = nil }
                continue
            }
            if line.hasPrefix("```") || line.hasPrefix("~~~") {
                flush()
                fence = String(line.prefix(3))
                paragraphs.append(Marker.code)
                continue
            }
            if line.hasPrefix("|") {
                if !inTable {
                    flush()
                    paragraphs.append(Marker.table)
                    inTable = true
                }
                continue
            }
            inTable = false
            if line.isEmpty || isRule(line) {
                flush()
                continue
            }
            let block = stripBlockMarks(line)
            let inline = stripInline(block)
            if isHeading(line) {
                // A heading reads as its own sentence.
                flush()
                if !inline.isEmpty { paragraphs.append(inline) }
            } else if isListItem(line) {
                flush()
                if !inline.isEmpty { paragraphs.append(inline) }
            } else if !inline.isEmpty {
                current.append(inline)
            }
        }
        flush()
        // Two cues in a row say the same thing once.
        var result: [String] = []
        for paragraph in paragraphs where !(paragraph == result.last && (paragraph == Marker.code || paragraph == Marker.table)) {
            result.append(paragraph)
        }
        return result.joined(separator: "\n")
    }

    private static func isRule(_ line: String) -> Bool {
        let compact = line.replacingOccurrences(of: " ", with: "")
        guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
        return compact.allSatisfy { $0 == first }
    }

    private static func isHeading(_ line: String) -> Bool {
        line.range(of: #"^#{1,6}\s"#, options: .regularExpression) != nil
    }

    private static func isListItem(_ line: String) -> Bool {
        line.range(of: #"^([-*+]|\d{1,3}[.)])\s"#, options: .regularExpression) != nil
    }

    private static func stripBlockMarks(_ line: String) -> String {
        var text = line
        // Quotes, possibly nested.
        while text.hasPrefix(">") { text = String(text.dropFirst()).trimmingCharacters(in: .whitespaces) }
        for pattern in [#"^#{1,6}\s+"#, #"^([-*+]|\d{1,3}[.)])\s+"#, #"^\[[ xX]\]\s+"#] {
            text = text.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
        }
        // A heading's closing hashes.
        text = text.replacingOccurrences(of: #"\s+#+$"#, with: "", options: .regularExpression)
        return text
    }

    private static func stripInline(_ line: String) -> String {
        var text = inlineCode(line)
        let rules: [(String, String)] = [
            (#"!\[[^\]]*\]\([^)]*\)"#, ""),            // images
            (#"\[([^\]]*)\]\([^)]*\)"#, "$1"),         // links read as their text
            (#"\[([^\]]*)\]\[[^\]]*\]"#, "$1"),        // reference links
            (#"<(https?|mailto|nuphos):[^>]*>"#, " \(Marker.link) "),  // autolinks
            (#"</?[A-Za-z][^>]*>"#, ""),                               // HTML tags
            (#"(https?://|www\.)[^\s)>\]`]+"#, " \(Marker.link) "),     // bare URLs
            (#"(\*\*|__|~~)"#, ""),                    // bold, strikethrough
            (#"(?<![\w*])\*(?!\s)([^*]+)(?<!\s)\*(?![\w*])"#, "$1"), // *italic*
            (#"(?<!\w)_(?!\s)([^_]+)(?<!\s)_(?!\w)"#, "$1"),         // _italic_, not snake_case
        ]
        for (pattern, template) in rules {
            text = text.replacingOccurrences(of: pattern, with: template, options: .regularExpression)
        }
        text = removingEmoji(text)
        return text.replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    /// Inline code keeps its words unless it is longer than
    /// `maxInlineCodeCharacters`, which reads as one cue.
    private static func inlineCode(_ line: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: #"(`+)([^`]*)\1"#) else { return line }
        var text = line
        let range = NSRange(text.startIndex..., in: text)
        for match in regex.matches(in: text, range: range).reversed() {
            guard let whole = Range(match.range, in: text), let body = Range(match.range(at: 2), in: text) else { continue }
            let code = text[body].trimmingCharacters(in: .whitespaces)
            let spoken = code.count > maxInlineCodeCharacters ? " \(Marker.inlineCode) " : code
            text.replaceSubrange(whole, with: spoken)
        }
        return text
    }

    /// Emoji and the joiners and modifiers that build them; digits and `#`,
    /// which Unicode also marks as emoji, stay.
    static func removingEmoji(_ text: String) -> String {
        var scalars = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            let properties = scalar.properties
            let isPictograph = properties.isEmojiPresentation
                || (properties.isEmoji && scalar.value > 0x238C)
            let isGlue = scalar.value == 0x200D || (0xFE00...0xFE0F).contains(scalar.value)
                || properties.isEmojiModifier || scalar.value == 0x20E3
                || (0xE0020...0xE007F).contains(scalar.value)
            if isPictograph || isGlue { continue }
            scalars.append(scalar)
        }
        return String(scalars)
    }

    // MARK: - Language

    /// One language for the whole reply, from its content rather than the app's
    /// language: any kana reads it in Japanese; more Han characters than Latin
    /// words reads it in Chinese; Hangul likewise in Korean, and Thai in Thai;
    /// anything else in English.
    static func language(of text: String, preferredLanguages: [String] = Locale.preferredLanguages) -> String {
        var kana = 0, han = 0, hangul = 0, thai = 0, latinWords = 0
        var inLatinWord = false
        for scalar in text.unicodeScalars {
            let v = scalar.value
            let isLatin = (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || (0xC0...0x24F).contains(v)
            if isLatin {
                if !inLatinWord { latinWords += 1 }
                inLatinWord = true
                continue
            }
            inLatinWord = false
            switch v {
            case 0x3040...0x30FF, 0x31F0...0x31FF, 0xFF66...0xFF9F: kana += 1
            case 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0x20000...0x2FA1F: han += 1
            case 0xAC00...0xD7AF, 0x1100...0x11FF, 0x3130...0x318F: hangul += 1
            case 0x0E00...0x0E7F: thai += 1
            default: break
            }
        }
        if kana > 0 { return "ja-JP" }
        if han > 0, han >= latinWords { return chinese(preferredLanguages) }
        if hangul > 0, hangul >= latinWords { return "ko-KR" }
        if thai > 0, thai >= latinWords { return "th-TH" }
        return english(preferredLanguages)
    }

    /// Traditional Chinese unless the person's languages put Simplified first.
    private static func chinese(_ preferred: [String]) -> String {
        guard let zh = preferred.first(where: { $0.lowercased().hasPrefix("zh") })?.lowercased() else { return "zh-TW" }
        if zh.contains("hans") || zh.hasSuffix("-cn") || zh.hasSuffix("-sg") { return "zh-CN" }
        return "zh-TW"
    }

    private static func english(_ preferred: [String]) -> String {
        guard let en = preferred.first(where: { $0.lowercased().hasPrefix("en-") }) else { return "en-US" }
        // `en-GB` or `en-Latn-GB` keep their region.
        let region = en.split(separator: "-").last.map(String.init) ?? "US"
        return region.count == 2 ? "en-\(region.uppercased())" : "en-US"
    }

    // MARK: - Cues and chunks

    /// Said in the reply's own language, so its voice can read them; the app
    /// language may differ from the reply's.
    struct Cues {
        let code: String
        let table: String
        let truncated: String
        /// One word in place of a URL.
        let link: String
        /// One word in place of long inline code.
        let inlineCode: String

        init(language: String) {
            switch language {
            case "ja-JP":
                (code, table, truncated) = ("コードは省略します。", "表は省略します。", "長いため、続きは画面でご覧ください。")
                (link, inlineCode) = ("リンク", "コード")
            case "zh-CN":
                (code, table, truncated) = ("此处省略代码。", "此处省略表格。", "内容较长，其余部分请在屏幕上查看。")
                (link, inlineCode) = ("链接", "代码")
            case let tag where tag.hasPrefix("zh"):
                (code, table, truncated) = ("此處省略程式碼。", "此處省略表格。", "內容較長，其餘部分請在畫面上查看。")
                (link, inlineCode) = ("連結", "程式碼")
            case "ko-KR":
                (code, table, truncated) = ("코드는 생략합니다.", "표는 생략합니다.", "내용이 길어 나머지는 화면에서 확인하세요.")
                (link, inlineCode) = ("링크", "코드")
            case "th-TH":
                (code, table, truncated) = ("ข้ามโค้ด", "ข้ามตาราง", "ส่วนที่เหลือของคำตอบนี้อยู่บนหน้าจอ")
                (link, inlineCode) = ("ลิงก์", "โค้ด")
            default:
                (code, table, truncated) = ("Code omitted.", "Table omitted.", "The rest of this reply is on screen.")
                (link, inlineCode) = ("link", "code")
            }
        }
    }

    /// Splits on paragraphs, then sentences, so no chunk passes `chunkCharacters`
    /// unless one sentence does.
    static func chunks(of text: String) -> [String] {
        var result: [String] = []
        var current = ""
        func push(_ piece: String) {
            let piece = piece.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !piece.isEmpty else { return }
            if current.isEmpty {
                current = piece
            } else if current.count + 1 + piece.count <= chunkCharacters {
                current += "\n" + piece
            } else {
                result.append(current)
                current = piece
            }
        }
        for paragraph in text.split(separator: "\n") {
            if paragraph.count <= chunkCharacters {
                push(String(paragraph))
                continue
            }
            var sentences: [String] = []
            String(paragraph).enumerateSubstrings(in: paragraph.startIndex..<paragraph.endIndex, options: .bySentences) { s, _, _, _ in
                if let s { sentences.append(s) }
            }
            for sentence in sentences {
                var rest = Substring(sentence)
                while rest.count > chunkCharacters {
                    let head = cut(String(rest), at: chunkCharacters)
                    push(String(head))
                    rest = rest.dropFirst(head.count)
                }
                push(String(rest))
            }
        }
        if !current.isEmpty { result.append(current) }
        return result
    }

    /// At most `limit` characters, ending after a sentence or a space when one is near the end.
    private static func cut(_ text: String, at limit: Int) -> Substring {
        let head = text.prefix(limit)
        let floor = head.index(head.startIndex, offsetBy: limit * 3 / 4, limitedBy: head.endIndex) ?? head.startIndex
        if let stop = head[floor...].lastIndex(where: { "。！？.!?\n".contains($0) }) {
            return head[...stop]
        }
        if let space = head[floor...].lastIndex(of: " ") { return head[..<space] }
        return head
    }
}
