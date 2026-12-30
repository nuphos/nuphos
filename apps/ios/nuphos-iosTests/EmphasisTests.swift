import CoreText
import Foundation
import MarkdownView
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// `*emphasis*` is italic and never underlined, so it cannot pass for a link.
/// Scripts without an italic face, such as Chinese, are slanted instead (#8605).
@MainActor
enum EmphasisTests {
    @Test static func slantsEveryScript() {
        for streaming in [false, true] {
            for word in ["owner", "強調", "强调", "きょうちょう", "カタカナ", "강조"] {
                let text = rendered("Ask the *\(word)* first", streaming: streaming)
                expectSlanted(text, over: word)
                #expect(!slanted(text, over: "Ask the"), Comment(rawValue: word))
                #expect(!slanted(text, over: "first"), Comment(rawValue: word))
            }
        }
        let mixed = rendered("*Ship 版本 today*", streaming: false)
        for word in ["Ship", "版本", "today"] { expectSlanted(mixed, over: word) }
        print("Emphasis slanted")
    }

    /// Bold inside or around emphasis is both, in the face bold alone has.
    @Test static func keepsBold() {
        for word in ["owner", "強調", "きょう", "강조"] {
            let bold = font(rendered("a **\(word)** b", streaming: false), over: word)
            for markdown in ["a ***\(word)*** b", "a **_\(word)_** b", "a *x **\(word)** y* b"] {
                let text = rendered(markdown, streaming: false)
                expectSlanted(text, over: word)
                expectSameWeight(font(text, over: word), bold, markdown)
            }
        }
        print("Bold emphasis kept")
    }

    @Test static func keepsInlineCodeAndEmoji() {
        let code = rendered("*run `make` 現在*", streaming: false)
        expectSlanted(code, over: "run")
        expectSlanted(code, over: "現在")
        #expect(!slanted(code, over: "make"))
        #expect(font(code, over: "make") == font(rendered("run `make` now", streaming: false), over: "make"))
        let emoji = rendered("*好 👍*", streaming: false)
        expectSlanted(emoji, over: "好")
        #expect(!slanted(emoji, over: "👍"))
        print("Code and emoji kept")
    }

    /// A link keeps its own underline, and gains no other.
    @Test static func keepsLinks() {
        for word in ["guide", "指南"] {
            let link = "[\(word)](https://example.com/guide)"
            let plain = underline(rendered("Read \(link) now", streaming: false), over: word)
            for markdown in ["Read *\(link)* now", "Read [*\(word)*](https://example.com/guide) now"] {
                let text = rendered(markdown, streaming: false)
                #expect(slanted(text, over: word), Comment(rawValue: markdown))
                #expect(underline(text, over: word) == plain, Comment(rawValue: markdown))
            }
        }
        print("Emphasised links kept")
    }

    @Test static func keepsHeadings() {
        for level in 1 ... 3 {
            for word in ["owner", "強調", "강조"] {
                let marks = String(repeating: "#", count: level)
                let text = rendered("\(marks) Ask \(word)A *\(word)B* first", streaming: false)
                expectSlanted(text, over: "\(word)B")
                #expect(!slanted(text, over: "Ask \(word)A"))
                expectSameWeight(font(text, over: "\(word)B"), font(text, over: "\(word)A"), "\(marks) \(word)")
            }
        }
        print("Heading emphasis kept")
    }

    @Test static func slantsTables() {
        let markdown = "| Head *owner* | 表頭 *強調* |\n| --- | --- |\n| Cell *ready* | 內容 *完成* |"
        let cells = hosted(markdown, streaming: false) { host in
            // The table lays its cells out after the text around it.
            var texts: [NSAttributedString] = []
            for _ in 0 ..< 50 {
                host.layoutIfNeeded()
                texts = all(TextLabelView.self, in: host).map(\.attributedText)
                if texts.contains(where: { $0.string.contains("完成") }) { break }
                RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
            }
            return texts
        }
        for (upright, word) in [("Head", "owner"), ("表頭", "強調"), ("Cell", "ready"), ("內容", "完成")] {
            guard let cell = cells.first(where: { $0.string.contains(word) }) else {
                Issue.record("no cell for \(word)")
                continue
            }
            expectSlanted(cell, over: word)
            #expect(!slanted(cell, over: upright), Comment(rawValue: upright))
            #expect(font(cell, over: word)?.pointSize == font(cell, over: upright)?.pointSize, Comment(rawValue: word))
        }
        if let header = cells.first(where: { $0.string.contains("owner") }) {
            expectSameWeight(font(header, over: "owner"), font(header, over: "Head"), "table header")
        }
        print("Table emphasis slanted")
    }

    // MARK: - Reading the drawn text

    private static func expectSlanted(_ text: NSAttributedString, over literal: String) {
        #expect(slanted(text, over: literal), "\(literal) is upright in \(text.string)")
        #expect(underline(text, over: literal) == 0, "\(literal) is underlined in \(text.string)")
    }

    /// Italic traits are ignored: only the size and the weight must match.
    private static func expectSameWeight(_ font: UIFont?, _ other: UIFont?, _ note: String) {
        guard let font, let other else {
            Issue.record("no font for \(note)")
            return
        }
        #expect(font.pointSize == other.pointSize, Comment(rawValue: note))
        #expect(abs(weight(font) - weight(other)) < 0.01, "\(note): \(font.fontName), \(other.fontName)")
    }

    private static func weight(_ font: UIFont) -> Double {
        let traits = CTFontCopyTraits(font as CTFont) as? [String: Any]
        return traits?[kCTFontWeightTrait as String] as? Double ?? 0
    }

    /// Whether all of `literal` is in an italic face or a leaned upright one.
    private static func slanted(_ text: NSAttributedString, over literal: String) -> Bool {
        let fonts = values(.font, in: text, over: literal).map { $0 as? UIFont }
        return !fonts.isEmpty && fonts.allSatisfy { font in
            guard let font = font.map({ $0 as CTFont }) else { return false }
            return CTFontGetSymbolicTraits(font).contains(.traitItalic) || CTFontGetMatrix(font).c > 0
        }
    }

    private static func font(_ text: NSAttributedString, over literal: String) -> UIFont? {
        values(.font, in: text, over: literal).first as? UIFont
    }

    private static func underline(_ text: NSAttributedString, over literal: String) -> Int {
        values(.underlineStyle, in: text, over: literal).map { $0 as? Int ?? 0 }.max() ?? 0
    }

    /// The attribute of each run in `literal`.
    private static func values(_ key: NSAttributedString.Key, in text: NSAttributedString, over literal: String) -> [Any?] {
        let range = (text.string as NSString).range(of: literal)
        guard range.location != NSNotFound else {
            Issue.record("\(literal) is not in \(text.string)")
            return []
        }
        var values: [Any?] = []
        text.enumerateAttribute(key, in: range) { value, _, _ in values.append(value) }
        return values
    }

    private static func rendered(_ markdown: String, streaming: Bool) -> NSAttributedString {
        hosted(markdown, streaming: streaming) { host in
            guard let view = all(MarkdownTextView.self, in: host).first else {
                Issue.record("no MarkdownTextView for \(markdown)")
                return NSAttributedString()
            }
            return view.textLabelView.attributedText
        }
    }

    private static func hosted<T>(_ markdown: String, streaming: Bool, read: (UIView) -> T) -> T {
        let host = UIHostingController(rootView: AssistantMarkdown(text: markdown, streaming: streaming))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        return read(host.view)
    }

    private static func all<T: UIView>(_ type: T.Type, in view: UIView) -> [T] {
        ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap { all(type, in: $0) }
    }
}
