import Foundation
import Testing
@testable import nuphos_ios

enum VisualizeTests {
    @Test static func run() {
        runsOnlyWhatItShould()
        clampsHeight()
        acceptsOnlyShortPromptsAndWebLinks()
        putsTheCspFirstInEveryShapeOfDocument()
        artifactRunsUnderThePolicyWithoutResourceHints()
        gatesActionsOnRealTaps()
        splitsFinishedPagesOutOfAReply()
        keepsUnfinishedOrOtherFencesAsCode()
        print("Visualize passed")
    }

    private static func runsOnlyWhatItShould() {
        #expect(Visualize.runs(language: "nuphos-visualize", code: "<p>x</p>"))
        #expect(Visualize.runs(language: "Visualize extra", code: "<p>x</p>"))
        #expect(!Visualize.runs(language: "html", code: "<p>x</p>"))
        #expect(!Visualize.runs(language: nil, code: "<p>x</p>"))
        #expect(!Visualize.runs(language: "visualize", code: " \n"))
        #expect(!Visualize.runs(language: "visualize", code: String(repeating: "x", count: Visualize.htmlMax + 1)))
    }

    private static func clampsHeight() {
        #expect(Visualize.clampHeight(1) == Visualize.minHeight)
        #expect(Visualize.clampHeight(300) == 300)
        #expect(Visualize.clampHeight(5000) == Visualize.maxHeight)
        #expect(Visualize.clampHeight(.nan) == Visualize.minHeight)
        #expect(Visualize.clampHeight(.infinity) == Visualize.minHeight)
    }

    private static func acceptsOnlyShortPromptsAndWebLinks() {
        #expect(Visualize.acceptPrompt("  Break it down ") == "Break it down")
        #expect(Visualize.acceptPrompt("   ") == nil)
        #expect(Visualize.acceptPrompt(nil) == nil)
        #expect(Visualize.acceptPrompt(String(repeating: "a", count: Visualize.promptMax + 1)) == nil)
        #expect(Visualize.acceptLink("https://example.com/a")?.absoluteString == "https://example.com/a")
        #expect(Visualize.acceptLink("mailto:a@example.com") != nil)
        #expect(Visualize.acceptLink("javascript:alert(1)") == nil)
        #expect(Visualize.acceptLink("file:///etc/passwd") == nil)
        #expect(Visualize.acceptLink("x https://example.com") == nil)
        #expect(Visualize.acceptLink("https://example.com/" + String(repeating: "a", count: Visualize.linkMax)) == nil)
    }

    private static func putsTheCspFirstInEveryShapeOfDocument() {
        for page in [
            "<p>MARK</p>",
            "<!doctype html><p>MARK</p>",
            "<html><body>MARK</body></html>",
            "<!DOCTYPE html><html><head></head><body>MARK</body></html>",
            "<html><head><title>t</title></head><body>MARK</body></html>",
            "<html a='>'><body>MARK</body></html>",
            "<html><head a='>'><title>t</title></head><body>MARK</body></html>",
            "<!--><body>MARK</body>",
            "<!----><script>MARK</script>",
            "<!--<head>--><script>MARK</script>",
            "<script>var s='<head>';MARK</script>",
        ] {
            let document = Visualize.document(page, dark: false)
            // The page follows a complete fixed head untouched, so nothing in it can come first.
            #expect(document.hasSuffix(page), Comment(rawValue: page))
            let head = String(document.dropLast(page.count))
            #expect(head.hasPrefix("<!doctype html><html><head>") && head.hasSuffix("</head>"), Comment(rawValue: page))
            #expect(head.components(separatedBy: "Content-Security-Policy").count == 2, Comment(rawValue: page))
        }
        #expect(Visualize.document("<p>x</p>", dark: true).contains("x-dns-prefetch-control"))
    }

    private static func artifactRunsUnderThePolicyWithoutResourceHints() {
        let page = "<link rel=\"preconnect\" href=\"https://x.test\"><link rel=stylesheet href=\"a.css\"><LINK REL='dns-prefetch' href='//y.test'><p>MARK</p>"
        let document = Visualize.artifactDocument(page)
        #expect(document.hasPrefix("<!doctype html><html><head>"))
        #expect(document.components(separatedBy: "Content-Security-Policy").count == 2)
        #expect(document.range(of: "Content-Security-Policy")!.lowerBound < document.range(of: "MARK")!.lowerBound)
        #expect(document.contains("x-dns-prefetch-control"))
        #expect(!document.contains("preconnect") && !document.contains("//y.test"))
        #expect(document.contains("<link rel=stylesheet href=\"a.css\">"))
        #expect(document.contains("name=\"viewport\""))
        let kept = "<link rel=\"stylesheet\" href=\"https://cdn.jsdelivr.net/preload.css\"><link rel=stylesheet href=/preload.css><link data-rel=preload href=a.css>"
        #expect(Visualize.stripResourceHints(kept) == kept)
        #expect(Visualize.stripResourceHints("<link rel=preload href=a.css><link rel='stylesheet preload' href=b.css><p>x</p>") == "<p>x</p>")
        #expect(Visualize.artifactDocument("<meta name=viewport content=x><p>a</p>").components(separatedBy: "viewport").count == 2)
    }

    private final class Clock { var ms = 0 }

    private static func gatesActionsOnRealTaps() {
        let clock = Clock()
        var gate = TapGate(now: { clock.ms })
        let taken1 = gate.take()
        #expect(!taken1, "no tap")
        gate.tap()
        let taken2 = gate.take()
        #expect(taken2, "a tap allows one action")
        let taken3 = gate.take()
        #expect(!taken3, "the tap is spent")
        clock.ms += 2000
        gate.tap()
        clock.ms += 1600
        let taken4 = gate.take()
        #expect(!taken4, "a stale tap")
        clock.ms += 10
        gate.tap()
        let taken5 = gate.take()
        #expect(taken5)
        clock.ms += 100
        gate.tap()
        let taken6 = gate.take()
        #expect(!taken6, "too soon after the last action")
        clock.ms += 1000
        gate.tap()
        let taken7 = gate.take()
        #expect(taken7)
    }

    private static func splitsFinishedPagesOutOfAReply() {
        let page = "<button onclick=\"nuphos.sendPrompt('Go')\">Go</button>"
        let text = "Here.\n\n```nuphos-visualize\n\(page)\n```\n\nDone."
        let segments = MarkdownImages.segments(of: text, visualize: true)
        #expect(segments == [.markdown("Here.\n"), .visualize(page), .markdown("\nDone.")], "got \(segments)")
        #expect(MarkdownImages.segments(of: "```visualize\n\(page)\n```", visualize: true) == [.visualize(page)])
    }

    private static func keepsUnfinishedOrOtherFencesAsCode() {
        let page = "<p>x</p>"
        for (text, visualize) in [
            ("```nuphos-visualize\n\(page)\n```", false),
            ("Hi\n```nuphos-visualize\n\(page)", true),
            ("```html\n\(page)\n```", true),
            ("```visualize\n\n```", true),
            ("```visualize\n" + String(repeating: "x", count: Visualize.htmlMax + 1) + "\n```", true),
            ("    ```visualize\n\(page)\n```", true),
        ] {
            #expect(MarkdownImages.segments(of: text, visualize: visualize) == [.markdown(text)], Comment(rawValue: text))
        }
    }
}
