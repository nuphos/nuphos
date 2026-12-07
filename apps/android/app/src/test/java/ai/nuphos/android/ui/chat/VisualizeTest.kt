package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.Visualize
import org.junit.Assert.*
import org.junit.Test

class VisualizeTest {
    @Test fun recognizesBothLanguages() {
        assertTrue(Visualize.runs("nuphos-visualize", "<p>hi</p>"))
        assertTrue(Visualize.runs("visualize", "<p>hi</p>"))
        assertTrue(Visualize.runs("Nuphos-Visualize title=x", "<p>hi</p>"))
        assertFalse(Visualize.runs("html", "<p>hi</p>"))
        assertFalse(Visualize.runs(null, "<p>hi</p>"))
    }

    @Test fun emptyOrOversizedStaysCode() {
        assertFalse(Visualize.runs("visualize", "  \n"))
        assertTrue(Visualize.runs("visualize", "x".repeat(Visualize.HTML_MAX)))
        assertFalse(Visualize.runs("visualize", "x".repeat(Visualize.HTML_MAX + 1)))
    }

    @Test fun heightIsClamped() {
        assertEquals(48, Visualize.clampHeight(0))
        assertEquals(300, Visualize.clampHeight(300))
        assertEquals(900, Visualize.clampHeight(5000))
    }

    @Test fun promptsAreTrimmedAndBounded() {
        assertEquals("go", Visualize.acceptPrompt("  go "))
        assertNull(Visualize.acceptPrompt("   "))
        assertNull(Visualize.acceptPrompt(null))
        assertNull(Visualize.acceptPrompt("x".repeat(4001)))
        assertNotNull(Visualize.acceptPrompt("x".repeat(4000)))
    }

    @Test fun onlyWebAndMailLinksOpen() {
        assertNotNull(Visualize.acceptLink("https://example.com/a"))
        assertNotNull(Visualize.acceptLink("mailto:a@b.co"))
        assertNull(Visualize.acceptLink("javascript:alert(1)"))
        assertNull(Visualize.acceptLink("file:///etc/passwd"))
        assertNull(Visualize.acceptLink("https://e.com/" + "a".repeat(2048)))
    }

    @Test fun documentCarriesPolicyAndBridge() {
        val vars = mapOf("--nuphos-text" to "#111111", "--bad name" to "x", "--nuphos-bg" to "red;}</style>")
        val doc = Visualize.document("<p>hi</p>", dark = false, vars = vars)
        assertTrue(doc.contains("connect-src 'none'"))
        assertTrue(doc.contains("window.nuphos"))
        assertTrue(doc.contains("--nuphos-text:#111111"))
        assertFalse(doc.contains("--bad name"))
        assertFalse(doc.contains("</style>\"") && doc.contains("red;}"))
        assertTrue(doc.contains("<body><p>hi</p></body>"))
        assertTrue(doc.contains("color-scheme:light"))
    }

    @Test fun fullDocumentsKeepTheirOwnStructure() {
        val withHead = Visualize.document("<html><head><title>t</title></head><body>x</body></html>", true, emptyMap())
        assertEquals(1, Regex("<head").findAll(withHead).count())
        assertTrue(withHead.indexOf("Content-Security-Policy") < withHead.indexOf("<title>"))
        assertTrue(withHead.contains("color-scheme:dark"))
        val noHead = Visualize.document("<html><body>x</body></html>", false, emptyMap())
        assertTrue(noHead.indexOf("Content-Security-Policy") < noHead.indexOf("<body>"))
    }
}
