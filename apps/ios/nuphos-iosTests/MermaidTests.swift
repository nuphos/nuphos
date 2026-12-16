import Foundation
import Testing
@testable import nuphos_ios

enum MermaidTests {
    @Test static func run() {
        recognizesMermaidFences()
        clampsHeight()
        escapesScriptClosersInJsonLiteral()
        putsCspFirstWithNoNetwork()
        splitsFinishedMermaidBlocksOnly()
    }

    private static func recognizesMermaidFences() {
        #expect(Mermaid.runs(language: "mermaid", code: "graph LR\nA-->B"))
        #expect(Mermaid.runs(language: "Mermaid title=flow", code: "graph LR\nA-->B"))
        #expect(!Mermaid.runs(language: "swift", code: "let x = 1"))
        #expect(!Mermaid.runs(language: nil, code: "graph LR\nA-->B"))
        #expect(!Mermaid.runs(language: "mermaid", code: "  \n "))
        #expect(!Mermaid.runs(language: "mermaid", code: String(repeating: "a", count: Mermaid.sourceMax + 1)))
    }

    private static func clampsHeight() {
        #expect(Mermaid.clampHeight(10) == Mermaid.minHeight)
        #expect(Mermaid.clampHeight(220) == 220)
        #expect(Mermaid.clampHeight(2000) == Mermaid.maxHeight)
        #expect(Mermaid.clampHeight(.nan) == Mermaid.minHeight)
        #expect(Mermaid.clampHeight(.infinity) == Mermaid.minHeight)
    }

    private static func escapesScriptClosersInJsonLiteral() {
        let encoded = Mermaid.jsonString("A[\"</script><script>alert(1)</script>\"]")
        #expect(!encoded.contains("</script>"))
        #expect(!encoded.contains("<"))
        #expect(encoded.contains("\\u003c\\/script>"))

        let doubleEscaped = Mermaid.jsonString("graph TD\nA[\"<!-- <script> demo\"] ==> B")
        #expect(!doubleEscaped.contains("<!--"))
        #expect(!doubleEscaped.contains("<script"))
        #expect(doubleEscaped.contains("\\u003c!-- \\u003cscript>"))
    }

    private static func putsCspFirstWithNoNetwork() {
        let doc = Mermaid.document("graph TD\nA-->B", dark: true)
        #expect(doc.contains("default-src 'none'"))
        #expect(doc.contains("connect-src 'none'"))
        #expect(doc.contains("securityLevel:'strict'"))
        #expect(doc.contains("color-scheme:dark"))
        let cspRange = doc.range(of: "Content-Security-Policy")
        let scriptRange = doc.range(of: "<script>")
        #expect(cspRange != nil && scriptRange != nil && cspRange!.lowerBound < scriptRange!.lowerBound)
    }

    private static func splitsFinishedMermaidBlocksOnly() {
        let finished = "Intro\n\n```mermaid\nflowchart LR\nA-->B\n```\n\nOutro"
        let segments = MarkdownImages.segments(of: finished, visualize: true)
        #expect(segments == [.markdown("Intro\n"), .mermaid("flowchart LR\nA-->B"), .markdown("\nOutro")])

        let streaming = MarkdownImages.segments(of: finished, visualize: false)
        #expect(streaming == [.markdown(finished)])

        let unclosed = "Intro\n\n```mermaid\nflowchart LR\nA-->B"
        #expect(MarkdownImages.segments(of: unclosed, visualize: true) == [.markdown(unclosed)])
    }
}
