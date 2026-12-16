package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.Mermaid
import org.junit.Assert.*
import org.junit.Test

class MermaidTest {
    @Test fun recognizesMermaidFencesOnly() {
        assertTrue(Mermaid.runs("mermaid", "graph LR\nA-->B"))
        assertTrue(Mermaid.runs("Mermaid title=flow", "graph LR\nA-->B"))
        assertFalse(Mermaid.runs("kotlin", "val x = 1"))
        assertFalse(Mermaid.runs(null, "graph LR\nA-->B"))
        assertFalse(Mermaid.runs("mermaid", "  \n "))
        assertTrue(Mermaid.runs("mermaid", "a".repeat(Mermaid.SOURCE_MAX)))
        assertFalse(Mermaid.runs("mermaid", "a".repeat(Mermaid.SOURCE_MAX + 1)))
    }

    @Test fun clampsInlineHeight() {
        assertEquals(Mermaid.MIN_HEIGHT, Mermaid.clampHeight(0))
        assertEquals(220, Mermaid.clampHeight(220))
        assertEquals(Mermaid.MAX_HEIGHT, Mermaid.clampHeight(2000))
    }

    @Test fun escapesScriptClosersInJsonLiteral() {
        val encoded = Mermaid.jsonString("A[\"</script><script>alert(1)</script>\"]")
        assertFalse(encoded.contains("</script>"))
        assertFalse(encoded.contains("<"))
        assertTrue(encoded.contains("\\u003c/script>"))
    }

    @Test fun escapesHtmlCommentScriptOpenInJsonLiteral() {
        val encoded = Mermaid.jsonString("graph TD\nA[\"<!-- <script> demo\"] ==> B")
        assertFalse(encoded.contains("<!--"))
        assertFalse(encoded.contains("<script"))
        assertTrue(encoded.contains("\\u003c!-- \\u003cscript>"))
    }

    @Test fun documentPutsStrictOfflineCspBeforeScript() {
        val doc = Mermaid.document("graph TD\nA-->B", dark = true)
        assertTrue(doc.contains("default-src 'none'"))
        assertTrue(doc.contains("connect-src 'none'"))
        assertTrue(doc.contains("securityLevel:'strict'"))
        assertTrue(doc.contains("color-scheme:dark"))
        assertTrue(doc.contains("<script src=\"/mermaid.min.js\"></script>"))
        assertTrue(doc.indexOf("Content-Security-Policy") < doc.indexOf("<script"))
    }
}
