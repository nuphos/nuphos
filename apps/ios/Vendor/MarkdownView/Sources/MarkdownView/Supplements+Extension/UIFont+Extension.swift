//
//  UIFont+Extension.swift
//  MarkdownView
//
//  Created by 秋星桥 on 2025/1/3.
//

import CoreText

#if canImport(UIKit)
    import UIKit

    public extension UIFont {
        var bold: UIFont {
            guard let descriptor = fontDescriptor.withSymbolicTraits(.traitBold) else { return self }
            return UIFont(descriptor: descriptor, size: 0)
        }

        var italic: UIFont {
            guard let descriptor = fontDescriptor.withSymbolicTraits(.traitItalic) else { return self }
            return UIFont(descriptor: descriptor, size: 0)
        }

        var monospaced: UIFont {
            let settings = [[
                UIFontDescriptor.FeatureKey.type: kNumberSpacingType,
                UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector,
            ]]

            let attributes = [UIFontDescriptor.AttributeName.featureSettings: settings]
            let newDescriptor = fontDescriptor.addingAttributes(attributes)
            return UIFont(descriptor: newDescriptor, size: 0)
        }
    }

#elseif canImport(AppKit)
    import AppKit

    public extension NSFont {
        var bold: NSFont {
            NSFontManager.shared.convert(self, toHaveTrait: .boldFontMask)
        }

        var italic: NSFont {
            NSFontManager.shared.convert(self, toHaveTrait: .italicFontMask)
        }

        var monospaced: NSFont {
            let settings = [[
                NSFontDescriptor.FeatureKey.typeIdentifier: kNumberSpacingType,
                NSFontDescriptor.FeatureKey.selectorIdentifier: kMonospacedNumbersSelector,
            ]]

            let attributes: [NSFontDescriptor.AttributeName: Any] = [.featureSettings: settings]
            let newDescriptor = fontDescriptor.addingAttributes(attributes)
            return NSFont(descriptor: newDescriptor, size: 0) ?? self
        }
    }
#endif

extension PlatformFont {
    /// Whether the font is an italic face, or was leaned by ``slanted``.
    var isSlanted: Bool {
        let font = self as CTFont
        return CTFontGetSymbolicTraits(font).contains(.traitItalic) || CTFontGetMatrix(font).c != 0
    }

    /// The italic face of the font, at its own size and weight.
    ///
    /// Many scripts have no italic face, Chinese, Japanese and Korean among
    /// them, so their upright glyphs are leaned instead. Emoji stay as they are.
    var slanted: PlatformFont {
        let font = self as CTFont
        guard !isSlanted, !CTFontGetSymbolicTraits(font).contains(.traitColorGlyphs) else { return self }
        // A family without an italic face can still answer with its upright one.
        if let italic = CTFontCreateCopyWithSymbolicTraits(font, 0, nil, .traitItalic, .traitItalic),
           CTFontGetSymbolicTraits(italic).contains(.traitItalic)
        {
            return italic as PlatformFont
        }
        var lean = CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0)
        return CTFontCreateCopyWithAttributes(font, 0, &lean, nil) as PlatformFont
    }
}

extension NSAttributedString {
    /// Where the text is set in a slanted font. Read before replacing fonts,
    /// so ``NSMutableAttributedString/slantFonts(in:)`` can restore it.
    var slantedRanges: [NSRange] {
        var ranges: [NSRange] = []
        enumerateAttribute(.font, in: NSRange(location: 0, length: length), options: []) { value, range, _ in
            if (value as? PlatformFont)?.isSlanted == true { ranges.append(range) }
        }
        return ranges
    }
}

extension NSMutableAttributedString {
    /// Slants every font in `ranges`. Resolve fallback fonts first: one picked
    /// afterwards for a script without an italic face would be upright.
    func slantFonts(in ranges: [NSRange]) {
        for range in ranges {
            enumerateAttribute(.font, in: range, options: []) { value, range, _ in
                guard let font = value as? PlatformFont else { return }
                addAttribute(.font, value: font.slanted, range: range)
            }
        }
    }
}
