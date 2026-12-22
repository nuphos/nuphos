import MarkdownParser
// `TextLabelView` comes from Litext, which MarkdownView
// re-exports — no separate product to link.
import MarkdownView
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

extension EnvironmentValues {
    /// Set where a message's text can take a reaction: its selection menu offers
    /// Add reaction, which calls this. Nil where it cannot.
    @Entry var addReaction: (() -> Void)?
    /// Set on a finished assistant reply: its selection menu offers Read aloud
    /// (or Stop reading while it is read), which calls this. Nil elsewhere.
    @Entry var readAloud: ReadAloudAction?
}

/// The selection menu's Read aloud entry for one reply (#6007).
struct ReadAloudAction {
    /// The reply is being read now, so the entry stops it.
    var isReading: () -> Bool
    /// Does what the entry says: stops the reading when it was shown as Stop
    /// reading, else reads the reply. Not decided again at the tap, when the
    /// reading may have ended since the menu opened.
    var perform: (_ stopping: Bool) -> Void
}

#if canImport(UIKit)
extension ReadAloudAction {
    /// The menu entry, titled from the reading state when the menu is built.
    /// Its tap does what that title said; `beforePerform` runs first.
    func menuAction(beforePerform: @escaping () -> Void = {}) -> UIAction {
        let reading = isReading()
        return UIAction(title: reading ? String(localized: "Stop reading") : String(localized: "Read aloud"),
                        image: UIImage(named: reading ? "lucide-square" : "lucide-volume-2")) { _ in
            beforePerform()
            perform(reading)
        }
    }
}
#endif

/// Text rendered as Markdown, only as wide as it needs; a transcript that
/// wants a full-width column frames it. Wraps the package's
/// `MarkdownTextView` directly (its SwiftUI `MarkdownView` wires no link
/// handler) so taps on links reach `onLink`; streaming deltas are throttled
/// the same way the package does it.
struct AssistantMarkdown: View {
    let text: String
    /// While the answer is still being written, its last marker is usually
    /// only half there.
    var streaming = false
    var theme = AssistantMarkdown.theme
    /// Each typed line stays a line, as in any chat app; Markdown would
    /// join a single newline into a space. For people's chat posts.
    var keepsLineBreaks = false
    /// A menu action starts a selection in the first text segment.
    var selectionRequest = 0
    /// A tapped link. Absent, links do nothing.
    var onLink: ((URL) -> Void)?
    /// Reads a file group the text cites. Absent, a cited file shows as a plain image link.
    var resolveTransfer: ((String) async throws -> TransferDownloadGroup)?
    /// The objects the text links to as read so far, its `nuphos://` links drawn as chips (#6602).
    /// Nil, they stay links.
    var chips: [EntityRef: ResolvedEntity]?

    @Environment(\.dynamicTypeSize) private var typeSize

    private var rendered: String {
        streaming ? StreamingMarkdown.closingOpenMarkers(in: text) : text
    }

    var body: some View {
        let segments = MarkdownImages.segments(of: rendered, visualize: !streaming)
        let firstText = segments.firstIndex { if case .markdown = $0 { return true }; return false }
        if segments.count == 1, case .markdown(let text) = segments[0] {
            markdown(text, selectionRequest: selectionRequest)
        } else {
            VStack(alignment: .leading, spacing: theme.spacings.paragraph) {
                ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
                    switch segment {
                    case .markdown(let text): markdown(text, selectionRequest: index == firstText ? selectionRequest : 0)
                    case .visualize(let html): visualization(html)
                    case .mermaid(let code): mermaid(code)
                    case .image(let url, let alt):
                        if let resolveTransfer, let groupId = MarkdownImages.replyGroupId(url) {
                            TransferCard(groupIds: [groupId], fromUser: false, resolve: resolveTransfer)
                        } else {
                            MarkdownImage(url: url, alt: alt, onLink: onLink)
                        }
                    }
                }
            }
        }
    }

    /// A finished page runs in a sandboxed web view; where it cannot, or fails, it stays the code it was.
    @ViewBuilder private func visualization(_ html: String) -> some View {
        #if canImport(UIKit)
        VisualizeBlock(html: html) { markdown(Self.fenced(html, language: "nuphos-visualize"), selectionRequest: 0) }
        #else
        markdown(Self.fenced(html, language: "nuphos-visualize"), selectionRequest: 0)
        #endif
    }

    /// A finished Mermaid block renders in an offline sandboxed web view; on failure it stays code.
    @ViewBuilder private func mermaid(_ code: String) -> some View {
        #if canImport(UIKit)
        MermaidBlock(source: code) { markdown(Self.fenced(code, language: "mermaid"), selectionRequest: 0) }
        #else
        markdown(Self.fenced(code, language: "mermaid"), selectionRequest: 0)
        #endif
    }

    /// `content` as a code fence that no backtick run inside it can close.
    private static func fenced(_ content: String, language: String) -> String {
        var longest = 0, run = 0
        for character in content {
            run = character == "`" ? run + 1 : 0
            longest = max(longest, run)
        }
        let fence = String(repeating: "`", count: max(3, longest + 1))
        return "\(fence)\(language)\n\(content)\n\(fence)"
    }

    private func markdown(_ text: String, selectionRequest: Int) -> some View {
        MarkdownTextRepresentable(text: text, theme: theme, typeSize: typeSize, plain: false, keepsLineBreaks: keepsLineBreaks, selectable: true, selectionRequest: selectionRequest, onLink: onLink, chips: chips)
    }

    static var theme: MarkdownTheme {
        var theme = MarkdownTheme.default
        #if canImport(UIKit)
        theme.colors.body = .label
        theme.colors.code = .label
        theme.fonts.body = Theme.Text.uiFont(.body)
        theme.fonts.bold = Theme.Text.uiFont(.body, weight: .semibold)
        theme.fonts.italic = Theme.Text.italicUIFont(.body)
        theme.fonts.codeInline = Theme.Text.monoUIFont(.subheadline)
        theme.fonts.code = Theme.Text.monoUIFont(.footnote)
        theme.fonts.largeTitle = Theme.Text.uiFont(.title3, weight: .bold)
        theme.fonts.title = Theme.Text.uiFont(.body, weight: .semibold)
        theme.fonts.footnote = Theme.Text.uiFont(.footnote)
        #endif
        theme.spacings.paragraph = 22
        theme.spacings.headingBefore = 24
        theme.spacings.list = 12
        return theme
    }

    #if canImport(UIKit)
    /// An `@mention` of a Bot or Task is a link to its session; it reads in the design system's
    /// link color, and every other link keeps the theme's.
    static func mentionsColored(_ document: NSAttributedString) -> NSAttributedString {
        let text = NSMutableAttributedString(attributedString: document)
        document.enumerateAttribute(.link, in: NSRange(location: 0, length: document.length)) { value, range, _ in
            let url = value as? URL ?? (value as? String).flatMap(URL.init(string:))
            guard let url, SessionLink.target(in: url) != nil,
                  document.attributedSubstring(from: range).string.hasPrefix("@") else { return }
            text.addAttribute(.foregroundColor, value: UIColor(Theme.link), range: range)
        }
        return text
    }
    #endif

    /// A message in a bubble: a short gap between paragraphs, tight lists.
    static var bubbleTheme: MarkdownTheme {
        var theme = Self.theme
        theme.spacings.paragraph = 8
        theme.spacings.headingBefore = 4
        theme.spacings.list = 4
        return theme
    }
}

/// The user's own words in the same label, as typed: no Markdown, every line
/// break kept, only as wide as the text. SwiftUI `Text` takes seconds to lay
/// out a long paste, and a transcript cell measures again whenever it is reused.
struct PlainMessageText: View {
    let text: String
    var selectable = true

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        MarkdownTextRepresentable(text: text, theme: Self.theme, typeSize: typeSize, plain: true, keepsLineBreaks: false, selectable: selectable, onLink: nil)
    }

    /// Every line break is a paragraph end to the label, so no paragraph gap.
    static var theme: MarkdownTheme {
        var theme = AssistantMarkdown.theme
        theme.spacings.paragraph = 0
        return theme
    }
}

/// A Markdown image on its own line: as wide as the reply allows, at most
/// 260 pt tall. Tapping it opens the pager. If it can't load, its URL is
/// shown as a link, as before.
private struct MarkdownImage: View {
    let url: URL
    let alt: String
    let onLink: ((URL) -> Void)?

    @State private var previewing = false

    private static let side: CGFloat = 260

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        AsyncImage(url: url) { phase in
            switch phase {
            case .success(let image):
                Button { previewing = true } label: {
                    image.resizable().scaledToFit()
                        .clipShape(shape)
                        .overlay(shape.strokeBorder(Theme.bubble))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(alt.isEmpty ? String(localized: "Image") : alt)
                .frame(maxHeight: Self.side, alignment: .leading)
            case .failure:
                Button(url.absoluteString) { onLink?(url) }
                    .buttonStyle(.plain)
                    .foregroundStyle(.tint)
                    .multilineTextAlignment(.leading)
            default:
                shape.fill(Theme.bubble).frame(width: Self.side * 0.75, height: Self.side / 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #if os(iOS)
        .fullScreenCover(isPresented: $previewing) { MediaPager(urls: [url], current: url) }
        #endif
    }
}

#if canImport(UIKit)
private struct MarkdownTextRepresentable: UIViewRepresentable {
    let text: String
    let theme: MarkdownTheme
    /// The theme's fonts are resolved from this; it is stored so that a new
    /// text size reaches `updateUIView`.
    let typeSize: DynamicTypeSize
    /// The text as typed rather than parsed as Markdown.
    let plain: Bool
    let keepsLineBreaks: Bool
    let selectable: Bool
    var selectionRequest = 0
    let onLink: ((URL) -> Void)?
    var chips: [EntityRef: ResolvedEntity]?

    func makeUIView(context: Context) -> MarkdownTextView {
        let view = ReactionMenuMarkdownTextView()
        view.theme = theme
        view.setContentHuggingPriority(.required, for: .vertical)
        view.setContentCompressionResistancePriority(.required, for: .vertical)
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.linkHandler = { [weak coordinator = context.coordinator] payload, _, _ in
            let url: URL? = switch payload {
            case .url(let u): u
            case .string(let s): URL(string: s)
            }
            if let url { coordinator?.onLink?(url) }
        }

        return view
    }

    func updateUIView(_ view: MarkdownTextView, context: Context) {
        context.coordinator.onLink = onLink
        context.coordinator.plain = plain
        context.coordinator.keepsLineBreaks = keepsLineBreaks
        if let view = view as? ReactionMenuMarkdownTextView {
            view.addReaction = context.environment.addReaction
            view.readAloud = context.environment.readAloud
            if view.chips != chips {
                view.chips = chips
                view.invalidateInlineDecoration()
            }
        }
        view.textLabelView.isSelectable = selectable
        context.coordinator.setTextThrottled(text, theme: theme, on: view)
        context.coordinator.selectText(request: selectionRequest, in: view)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: MarkdownTextView, context: Context) -> CGSize? {
        context.coordinator.sizeThatFits(proposal, for: uiView)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// The package's `MarkdownViewCoordinator`, minus the parts we don't use:
    /// applies text at most 20×/s and answers SwiftUI's width probes with
    /// the last concrete width so a resize never lays out for a stale one.
    @MainActor
    final class Coordinator: NSObject {
        static let throttleInterval: TimeInterval = 1 / 20

        var onLink: ((URL) -> Void)?
        var plain = false
        var keepsLineBreaks = false
        private var lastSelectionRequest = 0

        func selectText(request: Int, in view: MarkdownTextView) {
            guard request > lastSelectionRequest else { return }
            lastSelectionRequest = request
            DispatchQueue.main.async { [weak view] in
                guard let label = view?.textLabelView, label.isSelectable else { return }
                label.selectionRange = Self.wordRange(in: label.attributedText.string as NSString, at: 0)
            }
        }

        private var lastText = ""
        private var lastTheme: MarkdownTheme = .default
        private var applied = false
        /// The view `applied` refers to.
        private weak var appliedView: MarkdownTextView?
        private var width: CGFloat = 0
        /// A code block or table is drawn as wide as the label, but the label
        /// is only as wide as its longest line of text, so a short line above
        /// one would leave it a sliver. Text with one takes the whole width.
        private var fills = false
        private var pending: (text: String, theme: MarkdownTheme)?
        private var lastApplyDate: Date = .distantPast
        private var scheduled: Task<Void, Never>?

        func setTextThrottled(_ text: String, theme: MarkdownTheme, on view: MarkdownTextView) {
            // A row that leaves the lazy stack and comes back is handed a new,
            // empty view while this coordinator survives. What was applied to
            // the previous one says nothing about this one, so anything
            // remembered about it is dropped rather than skipping the apply —
            // that is what used to leave a one-line blank where the answer is.
            if appliedView !== view {
                scheduled?.cancel()
                scheduled = nil
                pending = nil
                applied = false
            }
            // A newly hosted/reused cell must have its real content before
            // its first size measurement, regardless of streaming throttling.
            if !applied {
                apply(text: text, theme: theme, to: view)
                return
            }
            let target = pending ?? (lastText, lastTheme)
            guard !applied || target.text != text || target.theme != theme else { return }
            let now = Date()
            if scheduled == nil, now.timeIntervalSince(lastApplyDate) >= Self.throttleInterval {
                apply(text: text, theme: theme, to: view)
                return
            }
            pending = (text, theme)
            guard scheduled == nil else { return }
            let delay = max(0, lastApplyDate.addingTimeInterval(Self.throttleInterval).timeIntervalSince(now))
            scheduled = Task { @MainActor [weak self, weak view] in
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                guard let self, !Task.isCancelled else { return }
                scheduled = nil
                guard let view, let pending else { return }
                apply(text: pending.text, theme: pending.theme, to: view)
            }
        }

        func sizeThatFits(_ proposal: ProposedViewSize, for view: MarkdownTextView) -> CGSize? {
            if proposal.width == 0 { return .zero }
            let fittingWidth: CGFloat
            if let proposed = proposal.width, proposed.isFinite, proposed > 0 {
                fittingWidth = proposed
                width = proposed
            } else if width > 0 {
                fittingWidth = width
            } else if view.bounds.width > 0 {
                fittingWidth = view.bounds.width
            } else {
                return nil
            }
            let size = view.boundingSize(for: fittingWidth)
            return CGSize(width: fills ? fittingWidth : min(fittingWidth, ceil(size.width)), height: ceil(size.height))
        }

        private func apply(text: String, theme: MarkdownTheme, to view: MarkdownTextView) {
            scheduled?.cancel()
            scheduled = nil
            pending = nil
            let content = if plain {
                MarkdownContent(blocks: [.paragraph(content: [.text(text)])], rendered: [:], highlightMaps: [:])
            } else if keepsLineBreaks {
                MarkdownContent(markdown: SingleTilde.escaped(text), theme: theme).linkingURLs.keepingLineBreaks
            } else {
                MarkdownContent(markdown: SingleTilde.escaped(text), theme: theme).linkingURLs
            }
            fills = content.blocks.contains(where: \.isWide)
            view.setContentImmediately(content, theme: theme)
            // Litext draws glyphs itself, so UIKit cannot infer their spoken text.
            // Expose the rendered label for plain and Markdown messages alike; it reads
            // its words as each document lands.
            let label = view.textLabelView
            label.isAccessibilityElement = true
            label.accessibilityTraits = .staticText
            view.invalidateIntrinsicContentSize()
            lastText = text
            lastTheme = theme
            applied = true
            appliedView = view
            lastApplyDate = Date()
        }

        /// The word around `index`, falling back to the character there when
        /// the press lands on punctuation or whitespace between words.
        static func wordRange(in string: NSString, at index: Int) -> NSRange? {
            guard string.length > 0 else { return nil }
            let clamped = min(max(index, 0), string.length - 1)
            var result = string.rangeOfComposedCharacterSequence(at: clamped)
            string.enumerateSubstrings(
                in: NSRange(location: 0, length: string.length),
                options: [.byWords, .substringNotRequired]
            ) { _, range, _, stop in
                if range.location > clamped {
                    stop.pointee = true
                } else if NSLocationInRange(clamped, range) {
                    result = range
                    stop.pointee = true
                }
            }
            return result
        }
    }
}

/// Offers Add reaction first in the selection menu where the message can take
/// one, as a channel post's menu offers it, and Read aloud after the system's
/// entries on a finished reply: a third entry ahead of Copy pushes Copy off the
/// menu's first page.
private final class ReactionMenuMarkdownTextView: MarkdownTextView {
    var addReaction: (() -> Void)?
    var readAloud: ReadAloudAction?
    /// See `AssistantMarkdown.chips`.
    var chips: [EntityRef: ResolvedEntity]?

    /// Each `nuphos://` link becomes a chip that is still the link: a tap on it reports the link.
    override func applyDocument(_ document: NSAttributedString, newContextViews: [UIView], animated: Bool) {
        let document = AssistantMarkdown.mentionsColored(document)
        textLabelView.accessibilityLabel = document.string
        guard let chips else { return super.applyDocument(document, newContextViews: newContextViews, animated: animated) }
        let text = NSMutableAttributedString(attributedString: document)
        document.enumerateAttribute(.link, in: NSRange(location: 0, length: document.length), options: .reverse) { value, range, _ in
            let url = value as? URL ?? (value as? String).flatMap(URL.init(string:))
            guard let url, let ref = EntityRef(url: url),
                  let font = document.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont else { return }
            let words = document.attributedSubstring(from: range).string
            let chip = ChipView(EntityChip(entity: chips[ref], text: words), words: words)
            let attachment = TextLabel.Attachment(size: chip.size, view: chip)
            // Centred on the line's capitals, as the desktop's chip sits in its text.
            attachment.descent = (chip.size.height - font.capHeight) / 2
            text.replaceCharacters(in: range, with: attachment.attributedString(attributes: [.link: value!, .font: font]))
        }
        super.applyDocument(text, newContextViews: newContextViews, animated: animated)
    }

    /// A chip in the text; the label under it takes the tap, and a copy reads its words.
    private final class ChipView: UIView, TextLabel.AttachmentRepresentable {
        private let host: UIHostingController<EntityChip>
        private let words: String
        let size: CGSize

        init(_ chip: EntityChip, words: String) {
            host = UIHostingController(rootView: chip)
            self.words = words
            let fit = host.sizeThatFits(in: CGSize(width: 220, height: EntityChip.height))
            size = CGSize(width: min(ceil(fit.width), 220), height: EntityChip.height)
            super.init(frame: CGRect(origin: .zero, size: size))
            isUserInteractionEnabled = false
            host.view.backgroundColor = .clear
            host.view.frame = bounds
            host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(host.view)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        func attributedStringRepresentation() -> NSAttributedString { NSAttributedString(string: words) }
    }

    override func textLabelView(_ textLabelView: TextLabelView, editMenuForSelection range: NSRange,
                                suggestedActions: [UIMenuElement]) -> UIMenu? {
        var leading: [UIMenuElement] = []
        var trailing: [UIMenuElement] = []
        if addReaction != nil {
            leading.append(UIAction(title: String(localized: "Add reaction"), image: UIImage(named: "lucide-smile-plus")) { [weak self, weak textLabelView] _ in
                textLabelView?.selectionRange = nil
                self?.addReaction?()
            })
        }
        if let readAloud {
            trailing.append(readAloud.menuAction { [weak textLabelView] in textLabelView?.selectionRange = nil })
        }
        guard !leading.isEmpty || !trailing.isEmpty else {
            return super.textLabelView(textLabelView, editMenuForSelection: range, suggestedActions: suggestedActions)
        }
        return UIMenu(children: leading + suggestedActions + trailing)
    }
}
#else
private struct MarkdownTextRepresentable: View {
    let text: String
    let theme: MarkdownTheme
    let typeSize: DynamicTypeSize
    let plain: Bool
    let keepsLineBreaks: Bool
    let selectable: Bool
    let onLink: ((URL) -> Void)?
    var body: some View {
        if plain { Text(text) } else { MarkdownView(SingleTilde.escaped(text), theme: theme) }
    }
}
#endif

/// The package's renderer joins a soft break (a single newline) into a space
/// and has no option to keep it, so the parsed tree turns each soft break into
/// a line separator: a new line in the same paragraph, without the gap a
/// paragraph end (`\n`) gets. Code blocks are untouched, so their highlighting
/// still applies.
private extension MarkdownContent {
    var keepingLineBreaks: MarkdownContent {
        MarkdownContent(blocks: blocks.map(\.keepingLineBreaks), rendered: rendered, highlightMaps: highlightMaps, locale: locale)
    }
}

/// Each bare URL ends where `BareURL` says, not at the next ASCII space. GFM
/// gives a bare URL a link whose text is that URL (a bare `www.` gets `http://`).
/// Inline code that is nothing but a web address links to it too, keeping its
/// code look: people quote a URL in backticks and still expect to open it.
private extension MarkdownContent {
    var linkingURLs: MarkdownContent {
        let linked = blocks.rewrite { (node: MarkdownInlineNode) -> [MarkdownInlineNode] in
            if case let .code(code) = node, BareURL.isWhole(code) {
                return [.link(destination: code, children: [node])]
            }
            guard case let .link(destination, children) = node, children.count == 1,
                  case let .text(literal) = children[0], destination.hasSuffix(literal),
                  let split = BareURL.split(literal)
            else { return [node] }
            let url = String(destination.dropLast(split.rest.count))
            return [.link(destination: url, children: [.text(split.url)]), .text(split.rest)]
        }
        return MarkdownContent(blocks: linked, rendered: rendered, highlightMaps: highlightMaps, locale: locale)
    }
}

private extension MarkdownBlockNode {
    /// A code block or a table, which the package draws as a view the label's width.
    var isWide: Bool {
        switch self {
        case .codeBlock, .table: true
        default: children.contains(where: \.isWide)
        }
    }

    var keepingLineBreaks: MarkdownBlockNode {
        switch self {
        case let .paragraph(content): .paragraph(content: content.map(\.keepingLineBreaks))
        case let .blockquote(children): .blockquote(children: children.map(\.keepingLineBreaks))
        case let .bulletedList(tight, items):
            .bulletedList(isTight: tight, items: items.map { RawListItem(children: $0.children.map(\.keepingLineBreaks)) })
        case let .numberedList(tight, start, items):
            .numberedList(isTight: tight, start: start, items: items.map { RawListItem(children: $0.children.map(\.keepingLineBreaks)) })
        case let .taskList(tight, items):
            .taskList(isTight: tight, items: items.map { RawTaskListItem(isCompleted: $0.isCompleted, children: $0.children.map(\.keepingLineBreaks)) })
        default: self
        }
    }
}

private extension MarkdownInlineNode {
    var keepingLineBreaks: MarkdownInlineNode {
        if case .softBreak = self { return .text("\u{2028}") }
        var node = self
        node.children = children.map(\.keepingLineBreaks)
        return node
    }
}

/// The chat's Markdown parsers (cmark's strikethrough extension and
/// Foundation's `AttributedString`) both strike text between two single `~`,
/// so `~/a and~/b` lost its tildes and drew `/a and` struck through. Only `~~`
/// means strikethrough here, as on Desktop: each lone `~` gets a backslash
/// before it is parsed. Text the parser takes literally keeps its tildes as
/// written, since a backslash would show there: fenced and indented code,
/// code spans, `<scheme:…>` autolinks, bare URLs, and the math the renderer
/// lifts out before parsing (`$$…$$`, `\[…\]`, `\(…\)`).
enum SingleTilde {
    static func escaped(_ markdown: String) -> String {
        guard markdown.contains("~") else { return markdown }
        var escaper = SingleTildeEscaper(markdown)
        return escaper.run()
    }
}

private struct SingleTildeEscaper {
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
