//
//  TableCellStyle.swift
//  MarkdownView
//

import Foundation
import MarkdownParser

#if canImport(UIKit)
    import UIKit
#elseif canImport(AppKit)
    import AppKit
#endif

/// How a table cell's text is styled from the theme: the header bold, text
/// without a colour in the body colour, and the column's alignment. The
/// table in the document and the full table in the sheet style alike.
@MainActor
struct TableCellStyle {
    let theme: MarkdownTheme

    func styledText(
        from source: NSAttributedString,
        isHeader: Bool,
        alignment: RawTableColumnAlignment,
    ) -> NSAttributedString {
        guard let attributedText = source.mutableCopy() as? NSMutableAttributedString else {
            return source
        }
        let range = NSRange(location: 0, length: attributedText.length)

        if isHeader, let headerFont = theme.table.headerFont {
            let slantedRanges = attributedText.slantedRanges
            attributedText.addAttribute(.font, value: headerFont, range: range)
            // The header font replaced the resolved fallback fonts too.
            slantedRanges.forEach { attributedText.fixAttributes(in: $0) }
            attributedText.slantFonts(in: slantedRanges)
            if let color = theme.table.headerTextColor {
                attributedText.addAttribute(.foregroundColor, value: color, range: range)
            }
        } else if isHeader {
            attributedText.enumerateAttribute(.font, in: range, options: []) {
                value, subRange, _ in
                if let existingFont = value as? PlatformFont {
                    attributedText.addAttribute(.font, value: headerFont(from: existingFont), range: subRange)
                } else {
                    attributedText.addAttribute(.font, value: theme.fonts.bold, range: subRange)
                }
            }
        }

        attributedText.enumerateAttribute(.foregroundColor, in: range, options: []) {
            value, subRange, _ in
            guard value == nil else { return }
            attributedText.addAttribute(
                .foregroundColor,
                value: theme.colors.body,
                range: subRange,
            )
        }

        if theme.table.usesTabularFigures {
            applyTabularFigures(to: attributedText)
        }
        applyParagraphStyle(to: attributedText, alignment: alignment)
        return attributedText
    }

    /// The header weight of `font`, the way `**strong**` text gets it:
    /// body text takes the theme's bold font, and anything else, such as
    /// inline code or a fallback font, keeps its face and gains the bold trait.
    private func headerFont(from font: PlatformFont) -> PlatformFont {
        guard font != theme.fonts.body else { return theme.fonts.bold }
        #if canImport(UIKit)
            let traits = font.fontDescriptor.symbolicTraits.union(.traitBold)
            let bold = font.fontDescriptor.withSymbolicTraits(traits)
                .map { UIFont(descriptor: $0, size: 0) } ?? font
        #elseif canImport(AppKit)
            let bold = font.bold
        #endif
        // The bold trait drops the lean of a font without an italic face.
        return font.isSlanted ? bold.slanted : bold
    }

    /// Digits of one width, so numbers line up down a column.
    private func applyTabularFigures(to attributedText: NSMutableAttributedString) {
        #if canImport(UIKit)
            attributedText.enumerateAttribute(.font, in: NSRange(location: 0, length: attributedText.length), options: []) { value, range, _ in
                guard let font = value as? UIFont else { return }
                let descriptor = font.fontDescriptor.addingAttributes([
                    .featureSettings: [[
                        UIFontDescriptor.FeatureKey.type: kNumberSpacingType,
                        UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector,
                    ]],
                ])
                attributedText.addAttribute(.font, value: UIFont(descriptor: descriptor, size: 0), range: range)
            }
        #endif
    }

    private func applyParagraphStyle(
        to attributedText: NSMutableAttributedString,
        alignment: RawTableColumnAlignment,
    ) {
        let range = NSRange(location: 0, length: attributedText.length)
        let textAlignment: NSTextAlignment = switch alignment {
        case .center:
            .center
        case .right:
            .right
        case .left, .none:
            .left
        }

        var updates: [(NSRange, NSMutableParagraphStyle)] = []
        attributedText.enumerateAttribute(.paragraphStyle, in: range, options: []) {
            value, subRange, _ in
            let paragraphStyle = (value as? NSParagraphStyle)?.mutableCopy()
                as? NSMutableParagraphStyle ?? .init()
            paragraphStyle.alignment = textAlignment
            paragraphStyle.lineBreakMode = .byWordWrapping
            updates.append((subRange, paragraphStyle))
        }
        for (subRange, paragraphStyle) in updates {
            attributedText.addAttribute(
                .paragraphStyle,
                value: paragraphStyle,
                range: subRange,
            )
        }
    }
}
