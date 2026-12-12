import Foundation
import Testing
@testable import nuphos_ios

enum MarkdownImagesTests {
    @Test static func run() {
        leavesTextWithoutImagesWhole()
        splitsAroundImageLines()
        splitsLabelledImageLines()
        splitsHtmlTablesAndMidLineImages()
        keepsFencedImages()
        recognisesCitedReplyFiles()
        print("Markdown images passed")
    }

    private static let shot = URL(string: "https://raw.githubusercontent.com/nuphos/pr-assets/abc/before.png")!

    private static func leavesTextWithoutImagesWhole() {
        let text = "Plain **answer** with a [link](https://example.com)."
        #expect(MarkdownImages.segments(of: text) == [.markdown(text)])
    }

    private static func splitsAroundImageLines() {
        let text = "**Before**\n\n![#1004 before](\(shot.absoluteString))\n\n![a](\(shot.absoluteString)) ![b](\(shot.absoluteString))\n\nDone."
        let segments = MarkdownImages.segments(of: text)
        #expect(segments == [
            .markdown("**Before**\n"),
            .image(shot, alt: "#1004 before"),
            .image(shot, alt: "a"),
            .image(shot, alt: "b"),
            .markdown("\nDone."),
        ], "got \(segments)")
    }

    /// A label may lead the images on a line, as in `A1 ![](design) ![](build)`.
    private static func splitsLabelledImageLines() {
        let text = "Design left, build right.\n\nA1 ![](\(shot.absoluteString)) ![](\(shot.absoluteString))\n\n- A2 ![b](\(shot.absoluteString))"
        let segments = MarkdownImages.segments(of: text)
        #expect(segments == [
            .markdown("Design left, build right.\n\nA1"),
            .image(shot, alt: ""),
            .image(shot, alt: ""),
            .markdown("\n- A2"),
            .image(shot, alt: "b"),
        ], "got \(segments)")
    }

    /// Agents also write `<img>` tags, images in a table, and images with text on both sides.
    private static func splitsHtmlTablesAndMidLineImages() {
        let u = shot.absoluteString
        #expect(MarkdownImages.segments(of: "<img src=\"\(u)\" width=\"260\" alt=\"a\">") == [.image(shot, alt: "a")])
        #expect(MarkdownImages.segments(of: "[![l](\(u))](https://example.com)") == [.image(shot, alt: "l")])
        #expect(MarkdownImages.segments(of: "See ![x](\(u)) here.") == [.markdown("See"), .image(shot, alt: "x"), .markdown("here.")])
        let table = "| A | B |\n|---|---|\n| ![a](\(u)) | <img src=\"\(u)\"> |\n\nDone."
        let segments = MarkdownImages.segments(of: table)
        #expect(segments == [
            .markdown("| A | B |\n|---|---|\n| a |  |"),
            .image(shot, alt: "a"),
            .image(shot, alt: ""),
            .markdown("\nDone."),
        ], "got \(segments)")
    }

    private static func keepsFencedImages() {
        for text in [
            "```md\n![x](\(shot.absoluteString))\n```",
            "    ![x](\(shot.absoluteString))",
            "![x](http://example.com/a.png)",
            "<img src=\"http://example.com/a.png\">",
            "Use `![x](\(shot.absoluteString))` to embed.",
        ] {
            #expect(MarkdownImages.segments(of: text) == [.markdown(text)], Comment(rawValue: text))
        }
    }

    private static func recognisesCitedReplyFiles() {
        let id = "0123456789abcdef01234567"
        #expect(MarkdownImages.replyGroupId(URL(string: "https://nuphos.ai/_reply-images/\(id)")!) == id)
        #expect(MarkdownImages.replyGroupId(shot) == nil)
        #expect(MarkdownImages.replyGroupId(URL(string: "https://example.com/_reply-images/\(id)")!) == nil)
        #expect(MarkdownImages.replyGroupId(URL(string: "https://nuphos.ai/_reply-images/abc")!) == nil)
        #expect(MarkdownImages.replyGroupId(URL(string: "https://nuphos.ai/_reply-images/\(id)/x")!) == nil)
        #expect(MarkdownImages.cites("See ![shot](https://nuphos.ai/_reply-images/\(id))", groupId: id))
    }
}
