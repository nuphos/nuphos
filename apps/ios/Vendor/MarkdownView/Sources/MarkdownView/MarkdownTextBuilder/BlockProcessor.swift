//
//  Created by ktiays on 2025/1/20.
//  Copyright (c) 2025 ktiays. All rights reserved.
//

import CoreText
import Litext
import MarkdownParser
#if canImport(UIKit)
    import UIKit
#elseif canImport(AppKit)
    import AppKit
#endif

// MARK: - BlockProcessor

@MainActor
final class BlockProcessor {
    private let theme: MarkdownTheme
    private let viewProvider: ReusableViewProvider
    private let context: MarkdownContent
    private let thematicBreakDrawing: TextBuilder.DrawingCallback?
    /// The view breaks are drawn for; see `MarkLineDrawingAction`.
    private let drawingOwner: ObjectIdentifier?
    private let inlineTextDecoration: TextBuilder.InlineTextDecoration?

    init(
        theme: MarkdownTheme,
        viewProvider: ReusableViewProvider,
        context: MarkdownContent,
        thematicBreakDrawing: TextBuilder.DrawingCallback?,
        drawingOwner: ObjectIdentifier?,
        inlineTextDecoration: TextBuilder.InlineTextDecoration?,
    ) {
        self.theme = theme
        self.viewProvider = viewProvider
        self.context = context
        self.thematicBreakDrawing = thematicBreakDrawing
        self.drawingOwner = drawingOwner
        self.inlineTextDecoration = inlineTextDecoration
    }

    func processHeading(level: Int, contents: [MarkdownInlineNode]) -> NSAttributedString {
        let font: PlatformFont = theme.headingFonts.isEmpty
            ? theme.fonts.title
            : theme.headingFonts[max(0, min(level, theme.headingFonts.count) - 1)]

        return buildWithParagraphSync { paragraph in
            paragraph.paragraphSpacing = theme.spacings.headingAfter ?? theme.spacings.paragraph
            paragraph.paragraphSpacingBefore = theme.spacings.headingBefore
        } content: {
            let string = contents.render(theme: theme, context: context, decoration: inlineTextDecoration)
            let fullRange = NSRange(location: 0, length: string.length)
            let slantedRanges = string.slantedRanges
            string.enumerateAttribute(.font, in: fullRange, options: []) { value, range, _ in
                // Inline code keeps its monospaced face inside a heading.
                guard (value as? PlatformFont) != theme.fonts.codeInline else { return }
                string.addAttribute(.font, value: font, range: range)
            }
            recolor(string, to: theme.accents.heading)
            // Replacing the font discarded the fallback the body text resolved
            // for its language, so resolve it again for the title font.
            MarkdownContentLocale.resolveFonts(in: string, fallbackLocale: context.locale)
            string.slantFonts(in: slantedRanges)
            return string
        }
    }

    func processParagraph(contents: [MarkdownInlineNode]) -> NSAttributedString {
        buildWithParagraphSync { paragraph in
            paragraph.paragraphSpacing = theme.spacings.paragraph
            paragraph.lineSpacing = 4
        } content: {
            let rendered = contents.render(theme: theme, context: context, decoration: inlineTextDecoration)
            if rendered.length == 0 {
                return NSMutableAttributedString(string: " ", attributes: [.font: theme.fonts.body])
            }
            return rendered
        }
    }

    /// Gives the body-coloured runs of `string` another colour, leaving links
    /// and anything else already coloured.
    private func recolor(_ string: NSMutableAttributedString, to color: PlatformColor?) {
        guard let color else { return }
        string.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: string.length), options: []) { value, range, _ in
            guard value == nil || (value as? PlatformColor) == theme.colors.body else { return }
            string.addAttribute(.foregroundColor, value: color, range: range)
        }
    }

    func processThematicBreak() -> NSAttributedString {
        if let space = theme.spacings.thematicBreak {
            // The paragraph above already left its spacing.
            let height = max(1, space - theme.spacings.paragraph)
            return buildWithParagraphSync { paragraph in
                paragraph.minimumLineHeight = height
                paragraph.maximumLineHeight = height
                paragraph.lineSpacing = 0
                paragraph.paragraphSpacing = 0
            } content: {
                .init(string: " ", attributes: [.font: PlatformFont.systemFont(ofSize: 1)])
            }
        }
        return buildWithParagraphSync {
            let drawingCallback = self.thematicBreakDrawing
            return .init(string: TextLabel.Attachment.replacementText, attributes: [
                .font: theme.fonts.body,
                .litextAttachment: TextLabel.Attachment.hold(attrString: .init(string: "\n\n")),
                .litextLineDrawingAction: MarkLineDrawingAction(
                    mark: .thematicBreak,
                    theme: theme,
                    owner: drawingOwner,
                ) { context, line, lineOrigin in
                    drawingCallback?(context, line, lineOrigin)
                },
            ])
        }
    }

    func processCodeBlock(
        language: String?,
        content: String,
        highlightMap: CodeHighlighter.HighlightMap?,
        highlightKey: Int,
    ) -> (NSAttributedString, CodeView) {
        let content = content.deletingSuffix(of: .whitespacesAndNewlines)
        let codeView = viewProvider.acquireCodeView()
        codeView.theme = theme
        codeView.language = language ?? ""
        codeView.highlightKey = highlightKey
        codeView.setContent(content, highlightMap: highlightMap, highlightKey: highlightKey)
        let appearance = ContextViewAttachment.Appearance.of(codeView)
        let text = buildWithParagraphSync { paragraph in
            // Reserve exactly what the view will occupy. Estimating the height from
            // the source text instead lets the two numbers drift apart, and the view
            // then paints over whatever follows it.
            paragraph.minimumLineHeight = appearance.size.height
        } content: {
            .init(string: TextLabel.Attachment.replacementText, attributes: [
                .font: theme.fonts.body,
                .litextAttachment: ContextViewAttachment(
                    representation: .init(string: content + "\n"),
                    appearance: appearance,
                ),
                .contextView: codeView,
            ])
        }
        return (text, codeView)
    }

    func processBlockquote(_ children: [MarkdownBlockNode]) -> NSAttributedString {
        guard !children.isEmpty else { return NSAttributedString() }

        if theme.accents.blockquoteBackground != nil {
            return filledBlockquote(children)
        }

        let result = NSMutableAttributedString()

        let baseParagraphStyle = NSMutableParagraphStyle()
        baseParagraphStyle.firstLineHeadIndent = 16
        baseParagraphStyle.headIndent = 16
        // No tail indent: a negative one hides from line origins and widths, so
        // the text layout gives up measuring from the laid-out frame and
        // typesets every document holding a quote twice per update.
        baseParagraphStyle.paragraphSpacing = 8
        baseParagraphStyle.lineSpacing = 4

        for child in children {
            guard case let .paragraph(content) = child else {
                assertionFailure("Blockquote should only contain paragraphs after flattening")
                continue
            }
            let paragraphContent = content.render(theme: theme, context: context, decoration: inlineTextDecoration)
            result.append(paragraphContent)
            if !result.string.hasSuffix("\n") {
                result.append(NSAttributedString(string: "\n", attributes: [.font: theme.fonts.body]))
            }
        }

        while result.string.hasSuffix("\n") {
            result.deleteCharacters(in: NSRange(location: result.length - 1, length: 1))
        }
        guard result.length > 0 else { return result }
//        result.append(.init(string: "\n"))

        // The quoting bar is positioned from these runs after layout rather than
        // stroked while drawing: a line drawing action only runs for the lines a
        // redraw happens to touch, so a bar painted from one line's action comes
        // out clipped to whatever band was dirty.
        result.addAttributes(
            [
                .paragraphStyle: baseParagraphStyle,
                .blockquoteGroup: BlockquoteGroup(),
            ],
            range: NSRange(location: 0, length: result.length),
        )
        result.append(.init(string: "\n", attributes: [
            .font: theme.fonts.body,
            .paragraphStyle: baseParagraphStyle,
        ]))

        return result
    }

    /// The quote's lines between two short spacer lines, which give the fill
    /// drawn behind them its padding.
    private func filledBlockquote(_ children: [MarkdownBlockNode]) -> NSAttributedString {
        let inset: CGFloat = 12
        let body = NSMutableParagraphStyle()
        body.firstLineHeadIndent = inset
        body.headIndent = inset
        body.tailIndent = -inset
        body.paragraphSpacing = 6
        body.lineSpacing = 4
        let spacer = NSMutableParagraphStyle()
        spacer.minimumLineHeight = 10
        spacer.maximumLineHeight = 10

        let content = NSMutableAttributedString()
        for case let .paragraph(nodes) in children {
            if content.length > 0 {
                content.append(.init(string: "\n", attributes: [.font: theme.fonts.body]))
            }
            content.append(nodes.render(theme: theme, context: context, decoration: inlineTextDecoration))
        }
        guard content.length > 0 else { return content }
        content.append(.init(string: "\n", attributes: [.font: theme.fonts.body]))
        content.addAttribute(.paragraphStyle, value: body, range: NSRange(location: 0, length: content.length))
        recolor(content, to: theme.accents.blockquoteText)
        // The last paragraph's gap would make the bottom padding deeper than the top.
        let last = body.mutableCopy() as! NSMutableParagraphStyle
        last.paragraphSpacing = 0
        content.addAttribute(.paragraphStyle, value: last,
                             range: (content.string as NSString).paragraphRange(for: NSRange(location: content.length - 1, length: 0)))

        let padding = NSAttributedString(string: "\u{200B}\n", attributes: [
            .font: PlatformFont.systemFont(ofSize: 1),
            .paragraphStyle: spacer,
        ])
        let result = NSMutableAttributedString(attributedString: padding)
        result.append(content)
        result.append(padding)
        result.addAttribute(.blockquoteGroup, value: BlockquoteGroup(), range: NSRange(location: 0, length: result.length))
        let after = spacer.mutableCopy() as! NSMutableParagraphStyle
        // Shorter by the line spacing already under the last line.
        after.minimumLineHeight = 6
        after.maximumLineHeight = 6
        after.paragraphSpacing = theme.spacings.paragraph
        result.addAttribute(.paragraphStyle, value: after, range: NSRange(location: result.length - 2, length: 2))
        return result
    }

    func processTable(
        columnAlignments: [RawTableColumnAlignment],
        rows: [RawTableRow],
    ) -> (NSAttributedString, TableView) {
        let tableView = viewProvider.acquireTableView()
        let representedText: NSAttributedString
        if let reused = tableView.representedText(
            reusingRows: rows,
            columnAlignments: columnAlignments,
            theme: theme,
            content: context,
        ) {
            representedText = reused
        } else {
            let contents = rows.map {
                $0.cells.map { rawCell in
                    rawCell.content.render(theme: theme, context: context, decoration: inlineTextDecoration)
                }
            }
            let allContent = contents
                .map { $0.map(\.string).joined(separator: "\t") }
                .joined(separator: "\n")
            representedText = NSAttributedString(string: allContent + "\n")
            tableView.setTheme(theme)
            tableView.setContents(contents, columnAlignments: columnAlignments)
            tableView.rememberRenderedSource(
                rows: rows,
                columnAlignments: columnAlignments,
                theme: theme,
                content: context,
                representedText: representedText,
            )
        }

        let appearance = ContextViewAttachment.Appearance.of(tableView)
        let text = buildWithParagraphSync { paragraph in
            paragraph.minimumLineHeight = appearance.size.height
        } content: {
            .init(string: TextLabel.Attachment.replacementText, attributes: [
                .font: theme.fonts.body,
                .litextAttachment: ContextViewAttachment(
                    representation: representedText,
                    appearance: appearance,
                ),
                .contextView: tableView,
            ])
        }
        return (text, tableView)
    }
}

// MARK: - Paragraph Helper

extension BlockProcessor {
    private func buildWithParagraphSync(
        withNewLine: Bool = true,
        modifier: (inout NSMutableParagraphStyle) -> Void = { _ in },
        content: () -> NSMutableAttributedString,
    ) -> NSMutableAttributedString {
        var paragraphStyle: NSMutableParagraphStyle = .init()
        paragraphStyle.paragraphSpacing = theme.spacings.paragraph
        paragraphStyle.lineSpacing = 4
        modifier(&paragraphStyle)

        let string = content()
        string.addAttributes(
            [.paragraphStyle: paragraphStyle],
            range: .init(location: 0, length: string.length),
        )
        if withNewLine, !string.string.hasSuffix("\n") {
            string.append(.init(string: "\n"))
        }
        return string
    }
}
