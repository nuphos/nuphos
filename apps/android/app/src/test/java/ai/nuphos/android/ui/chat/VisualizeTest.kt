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
        assertTrue(doc.contains("</head><p>hi</p>"))
        assertTrue(doc.contains("color-scheme:light"))
    }

    @Test fun fullDocumentsKeepTheirContentAfterThePolicy() {
        val doc = Visualize.document("<html><head><title>t</title></head><body>x</body></html>", true, emptyMap())
        assertTrue(doc.indexOf("Content-Security-Policy") < doc.indexOf("<title>"))
        assertTrue(doc.contains("color-scheme:dark"))
    }

    @Test fun artifactRunsUnderThePolicyWithoutResourceHints() {
        val page = "<link rel=\"preconnect\" href=\"https://x.test\"><link rel=stylesheet href=\"a.css\"><LINK REL='dns-prefetch' href='//y.test'><p>MARK</p>"
        val doc = Visualize.artifactDocument(page)
        assertTrue(doc.startsWith("<!doctype html><html><head>"))
        assertEquals(1, Regex("Content-Security-Policy").findAll(doc).count())
        assertTrue(doc.indexOf("Content-Security-Policy") < doc.indexOf("MARK"))
        assertTrue(doc.contains("x-dns-prefetch-control"))
        assertFalse(doc.contains("preconnect") || doc.contains("dns-prefetch\" href") || doc.contains("//y.test"))
        assertTrue(doc.contains("<link rel=stylesheet href=\"a.css\">"))
        assertTrue(doc.contains("name=\"viewport\""))
        val kept = "<link rel=\"stylesheet\" href=\"https://cdn.jsdelivr.net/preload.css\"><link rel=stylesheet href=/preload.css><link data-rel=preload href=a.css>"
        assertEquals(kept, Visualize.stripResourceHints(kept))
        assertEquals("<p>x</p>", Visualize.stripResourceHints("<link rel=preload href=a.css><link rel='stylesheet preload' href=b.css><p>x</p>"))
        assertEquals(1, Regex("name=.?viewport").findAll(Visualize.artifactDocument("<meta name=viewport content=x><p>a</p>")).count())
    }

    @Test fun artifactHoldsThePageScaleUnlessThePageIsDrawnWiderOrZoomedOut() {
        fun viewports(page: String) = Regex("<meta\\b[^>]*\\bviewport\\b[^>]*>", RegexOption.IGNORE_CASE)
            .findAll(Visualize.artifactDocument("$page<p>x</p>")).map { it.value }.toList()
        assertEquals(listOf("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,minimum-scale=1\">"), viewports(""))
        assertEquals(listOf("<meta name=\"viewport\" content=\"minimum-scale=1,width=device-width, initial-scale=1\">"),
            viewports("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"))
        for (content in listOf("width=1024", "width=device-width,initial-scale=0.5")) {
            val own = "<meta name=\"viewport\" content=\"$content\">"
            assertEquals(listOf(own), viewports(own))
        }
    }

    @Test fun cspComesBeforeContentInEveryDocumentShape() {
        listOf(
            "<!doctype html><html><head><title>t</title></head><body>MARK</body></html>",
            "<!DOCTYPE html>\n<!-- note -->\n<html lang=\"en\"><body>MARK</body></html>",
            "<html><body>MARK</body></html>",
            "<head><title>t</title></head><body>MARK</body>",
            "<p>MARK</p>",
            "<html a='>'><body>MARK</body></html>",
            "<html><head a='>'><title>t</title></head><body>MARK</body></html>",
            "<!--><body>MARK</body>",
            "<!----><script>MARK</script>",
            "<!--<head>--><script>MARK</script>",
            "<script>var s='<head>';MARK</script>",
        ).forEach { page ->
            val doc = Visualize.document(page, false, emptyMap())
            // The page is appended untouched after a complete fixed head, so nothing it contains
            // can sit ahead of the policy.
            assertTrue(page, doc.endsWith(page))
            val head = doc.removeSuffix(page)
            assertTrue(page, head.startsWith("<!doctype html><html><head>"))
            assertTrue(page, head.endsWith("</head>"))
            assertEquals(page, 1, Regex("Content-Security-Policy").findAll(head).count())
            assertTrue(page, head.indexOf("Content-Security-Policy") < head.indexOf("window.nuphos"))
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

    @Test fun inlinePagesLockTheirFramesBeforeAnyOtherScript() {
        val page = "<script>var first=1</script><iframe srcdoc='x'></iframe>"
        val doc = Visualize.document(page, dark = false, vars = emptyMap())
        val guard = doc.indexOf("new Watch(")
        assertTrue("frame lock missing", guard > 0)
        assertTrue(guard < doc.indexOf("window.nuphos"))
        assertTrue(guard < doc.indexOf("var first=1"))
        assertTrue(doc.contains("RTCPeerConnection"))
    }

    @Test fun artifactPagesLockTheirFramesBeforeAnyOtherScript() {
        val doc = Visualize.artifactDocument("<script>var first=1</script><iframe srcdoc='x'></iframe>")
        val guard = doc.indexOf("new Watch(")
        assertTrue("frame lock missing", guard > 0)
        assertTrue(guard > doc.indexOf("Content-Security-Policy"))
        assertTrue(guard < doc.indexOf("var first=1"))
    }

    @Test fun declarativeShadowRootsAreInertWithOddQuoting() {
        val html = "<div><template x=a' shadowrootmode=open><iframe srcdoc=x></iframe></template></div>"
        for (out in listOf(Visualize.document(html, false, emptyMap()), Visualize.artifactDocument(html))) {
            assertFalse(out.contains(" shadowrootmode="))
        }
    }

    @Test fun declarativeShadowRootsAreInert() {
        val html = "<div><template shadowrootmode=\"open\"><iframe></iframe></template><TEMPLATE id=k shadowroot='closed'></TEMPLATE><template id=\"keep\"></template></div>"
        for (out in listOf(Visualize.document(html, false, emptyMap()), Visualize.artifactDocument(html))) {
            assertFalse(out.contains(" shadowrootmode=") || out.contains(" shadowroot="))
            assertTrue(out.contains("<template id=\"keep\">"))
        }
    }
}
