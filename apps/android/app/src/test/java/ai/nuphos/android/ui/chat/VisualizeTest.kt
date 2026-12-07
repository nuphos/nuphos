package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.TapGate
import ai.nuphos.android.ui.components.Visualize
import ai.nuphos.android.ui.components.isTap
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

    private fun cspBefore(doc: String, content: String): Boolean {
        val csp = doc.indexOf("Content-Security-Policy")
        return csp >= 0 && csp < doc.indexOf(content)
    }

    @Test fun cspIsNotHiddenInsideTheirComment() {
        val page = "<!--<head>--><script>fetch('/x')</script>"
        val doc = Visualize.document(page, false, emptyMap())
        assertTrue(cspBefore(doc, "<script>fetch"))
        assertTrue("The policy must come before the page's comment", doc.indexOf("Content-Security-Policy") < doc.indexOf("<!--<head>"))
    }

    @Test fun cspIsNotPlacedInsideScriptText() {
        val page = "<body><script>var s='<head>';fetch('/x')</script></body>"
        val doc = Visualize.document(page, false, emptyMap())
        assertTrue(cspBefore(doc, "<script>var s"))
    }

    @Test fun cspComesBeforeContentInEveryDocumentShape() {
        listOf(
            "<!doctype html><html><head><title>t</title></head><body>MARK</body></html>",
            "<!DOCTYPE html>\n<!-- note -->\n<html lang=\"en\"><body>MARK</body></html>",
            "<html><body>MARK</body></html>",
            "<head><title>t</title></head><body>MARK</body>",
            "<p>MARK</p>",
        ).forEach { page ->
            val doc = Visualize.document(page, false, emptyMap())
            assertTrue(page, cspBefore(doc, "MARK"))
            assertTrue(page, doc.indexOf("Content-Security-Policy") < doc.indexOf("window.nuphos"))
            assertEquals(page, 1, Regex("Content-Security-Policy").findAll(doc).count())
        }
    }

    @Test fun dnsPrefetchIsOff() {
        assertTrue(Visualize.document("<p>x</p>", false, emptyMap()).contains("x-dns-prefetch-control\" content=\"off\""))
    }

    @Test fun onlyRealTapsCount() {
        assertTrue(isTap(2f, 2f, 120, slop = 8f))
        assertFalse("a scroll", isTap(0f, 80f, 120, slop = 8f))
        assertFalse("a long press", isTap(0f, 0f, 900, slop = 8f))
    }

    private class Clock { var t = 10_000L }

    @Test fun nothingHappensWithoutATap() {
        val clock = Clock()
        val gate = TapGate({ clock.t })
        assertFalse(gate.take())
    }

    @Test fun aTapAllowsOneActionOnly() {
        val clock = Clock()
        val gate = TapGate({ clock.t })
        gate.tap()
        assertTrue(gate.take())
        assertFalse("the tap is used up", gate.take())
    }

    @Test fun aTapGoesStale() {
        val clock = Clock()
        val gate = TapGate({ clock.t })
        gate.tap()
        clock.t += 2_000
        assertFalse(gate.take())
    }

    @Test fun actionsAreRateLimitedEvenWithFreshTaps() {
        val clock = Clock()
        val gate = TapGate({ clock.t })
        gate.tap(); assertTrue(gate.take())
        clock.t += 300; gate.tap()
        assertFalse(gate.take())
        clock.t += 900; gate.tap()
        assertTrue(gate.take())
    }
}
