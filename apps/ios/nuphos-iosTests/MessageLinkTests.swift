import Foundation
import MarkdownView
import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

/// A message's link is tappable exactly where its rendered text carries a
/// `.link`: the label sends a tap there, and only there, to `onLink`.
@MainActor
enum MessageLinkTests {
    @Test static func run() {
        let url = "https://example.com/docs/setup"
        for (markdown, linked) in [
            ("See [the setup guide](\(url)) first", "the setup guide"),
            ("See \(url) first", url),
            ("See `\(url)` first", url),
            ("See \(url)，然後重試", url),
        ] {
            let text = rendered(markdown)
            #expect(link(in: text, over: linked) == url, "\(markdown) → \(text.string)")
        }
        for code in ["npm install", "ftp://example.com/file", "https://example.com/a b", "see https://example.com"] {
            let text = rendered("Run `\(code)` now")
            #expect(!hasLink(text), "`\(code)` must stay plain code")
        }
        print("Message links passed")
    }

    /// The attributed text a hosted message draws for `markdown`.
    private static func rendered(_ markdown: String) -> NSAttributedString {
        let host = UIHostingController(rootView: AssistantMarkdown(text: markdown, keepsLineBreaks: true, onLink: { _ in }))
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

    private static func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let match = view as? T { return match }
        return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }

    /// The link over every character of `literal` in `text`, when they share one.
    private static func link(in text: NSAttributedString, over literal: String) -> String? {
        let range = (text.string as NSString).range(of: literal)
        guard range.location != NSNotFound else { return nil }
        var effective = NSRange()
        guard let value = text.attribute(.link, at: range.location, longestEffectiveRange: &effective, in: range),
              NSEqualRanges(effective, range)
        else { return nil }
        return (value as? URL)?.absoluteString ?? value as? String
    }

    private static func hasLink(_ text: NSAttributedString) -> Bool {
        var found = false
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, _, stop in
            if value != nil { found = true; stop.pointee = true }
        }
        return found
    }
}
