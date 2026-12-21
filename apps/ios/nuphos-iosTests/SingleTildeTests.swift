import Foundation
import MarkdownView
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// Only `~~` strikes text through. Two lone `~` in one paragraph, as in
/// `~/a and~/b`, stay tildes in replies and reasoning summaries alike.
@MainActor
enum SingleTildeTests {
    @Test static func escapesOnlyLoneTildes() {
        for (markdown, expected) in [
            ("Keep ~/a and~/b", #"Keep \~/a and\~/b"#),
            ("about ~3 GB to~5 GB", #"about \~3 GB to\~5 GB"#),
            ("~~double~~ and ~one", #"~~double~~ and \~one"#),
            (#"already \~ escaped"#, #"already \~ escaped"#),
            (#"a \\~b"#, #"a \\\~b"#),
            ("no tilde here", "no tilde here"),
        ] {
            #expect(SingleTilde.escaped(markdown) == expected, Comment(rawValue: markdown))
        }
        print("Lone tildes escaped")
    }

    @Test static func leavesLiteralTextAsWritten() {
        for (markdown, expected) in [
            // Code spans, of any backtick length.
            ("`~/a and~/b` then ~c", "`~/a and~/b` then \\~c"),
            ("``a`~b`` ~", "``a`~b`` \\~"),
            // Fences of backticks or tildes; a longer fence closes only at a run as long.
            ("```sh\nls ~/a and~/b\n```\n~x", "```sh\nls ~/a and~/b\n```\n\\~x"),
            ("~~~\n~/a and~/b\n~~~", "~~~\n~/a and~/b\n~~~"),
            ("````\n```\n~/a\n````\n~", "````\n```\n~/a\n````\n\\~"),
            ("- step\n  ```\n  cd ~/a\n  ```", "- step\n  ```\n  cd ~/a\n  ```"),
            // Indented code, but not an indented list continuation.
            ("Run:\n\n    cd ~/a\n\nthen ~b", "Run:\n\n    cd ~/a\n\nthen \\~b"),
            ("- item\n\n    see ~/a", "- item\n\n    see \\~/a"),
            // Math the renderer lifts out before parsing, where `~` is a LaTeX space.
            ("$$a~b$$ ~", "$$a~b$$ \\~"),
            (#"\(a~b\) ~"#, #"\(a~b\) \~"#),
            ("\\[\nx~y\n\\] ~", "\\[\nx~y\n\\] \\~"),
            // Autolinks and bare URLs, where a backslash would stay in the link.
            ("<https://example.com/~u> ~", "<https://example.com/~u> \\~"),
            ("see https://example.com/~u and ~v", "see https://example.com/~u and \\~v"),
            // A scheme URL links after anything but an ASCII letter, as in CJK prose.
            ("網址：https://example.com/~u 和 ~v", "網址：https://example.com/~u 和 \\~v"),
            ("看https://example.com/~u", "看https://example.com/~u"),
            ("\"https://example.com/~u\"", "\"https://example.com/~u\""),
            ("ftp://example.com/~u ~", "ftp://example.com/~u \\~"),
            // After an ASCII letter it is not a link, and `www.` links only after a space or `*_~(`.
            ("xhttps://example.com/~u", "xhttps://example.com/\\~u"),
            ("看www.example.com/~u", "看www.example.com/\\~u"),
        ] {
            #expect(SingleTilde.escaped(markdown) == expected, Comment(rawValue: markdown))
        }
        print("Literal tildes kept")
    }

    /// While streaming, the open fence or code span is closed first, so its
    /// tildes are still taken as code.
    @Test static func keepsStreamingCodeAsWritten() {
        for (partial, expected) in [
            ("```sh\ncd ~/a and~/b", "```sh\ncd ~/a and~/b\n```"),
            ("run `cd ~/a and~/b", "run `cd ~/a and~/b`"),
            ("so ~/a and~/b", #"so \~/a and\~/b"#),
        ] {
            let escaped = SingleTilde.escaped(StreamingMarkdown.closingOpenMarkers(in: partial))
            #expect(escaped == expected, Comment(rawValue: partial))
        }
        print("Streaming tildes kept")
    }

    @Test static func rendersLoneTildesUnstruck() {
        for streaming in [false, true] {
            for markdown in [
                "Keep ~/a and~/b", "about ~3 GB to~5 GB", "x~y~z",
                "網址：https://example.com/~u 和 ~v", "看https://example.com/~u",
            ] {
                let text = rendered(markdown, streaming: streaming)
                #expect(plain(text) == markdown, "\(markdown) → \(text.string)")
                #expect(!struck(text), Comment(rawValue: markdown))
            }
            let text = rendered("Keep ~~double~~ struck", streaming: streaming)
            #expect(plain(text) == "Keep double struck", Comment(rawValue: text.string))
            #expect(struck(text, over: "double"))
            let code = rendered("Run `cd ~/a and~/b` now", streaming: streaming)
            #expect(plain(code) == "Run cd ~/a and~/b now", Comment(rawValue: code.string))
        }
        print("Rendered tildes passed")
    }

    @Test static func reasoningKeepsLoneTildes() {
        let text = ReasoningText.attributed("Keep ~/a and~/b, strike ~~old~~")
        #expect(String(text.characters) == "Keep ~/a and~/b, strike old", Comment(rawValue: String(text.characters)))
        let struckRuns = text.runs.filter { $0.inlinePresentationIntent?.contains(.strikethrough) == true }
        #expect(struckRuns.map { String(text[$0.range].characters) } == ["old"])
        #expect(ReasoningText.headline("**Plan** for ~/a and~/b") == "Plan for ~/a and~/b")
        print("Reasoning tildes passed")
    }

    /// The attributed text a hosted message draws for `markdown`.
    private static func rendered(_ markdown: String, streaming: Bool) -> NSAttributedString {
        let host = UIHostingController(rootView: AssistantMarkdown(text: markdown, streaming: streaming))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        guard let view = find(MarkdownTextView.self, in: host.view) else {
            Issue.record("no MarkdownTextView for \(markdown)")
            return NSAttributedString()
        }
        return view.textLabelView.attributedText
    }

    /// The drawn characters, without the blank spacer attachments (U+FFFC)
    /// MarkdownView pads inline code with.
    private static func plain(_ text: NSAttributedString) -> String {
        text.string.replacingOccurrences(of: "\u{FFFC}", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let match = view as? T { return match }
        return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }

    /// Whether any of `text`, or all of `literal` in it, is struck through.
    private static func struck(_ text: NSAttributedString, over literal: String? = nil) -> Bool {
        let range = literal.map { (text.string as NSString).range(of: $0) } ?? NSRange(location: 0, length: text.length)
        guard range.location != NSNotFound else { return false }
        if literal != nil {
            var effective = NSRange()
            let style = text.attribute(.strikethroughStyle, at: range.location, longestEffectiveRange: &effective, in: range)
            return (style as? Int ?? 0) != 0 && NSEqualRanges(effective, range)
        }
        var found = false
        text.enumerateAttribute(.strikethroughStyle, in: range) { value, _, stop in
            if (value as? Int ?? 0) != 0 { found = true; stop.pointee = true }
        }
        return found
    }
}
