package ai.nuphos.android

import ai.nuphos.android.ui.components.LocalVisualizePrompt
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

/** Synthetic `nuphos-visualize` replies only. This fixture does not read or change account data. */
class VisualizeFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    private val page = """<div class="nx-card" style="height:300px"><b>Weekly runs</b>
<svg width="200" height="80"><rect x="10" y="20" width="30" height="60" fill="var(--nuphos-series-1)"/><rect x="60" y="40" width="30" height="40" fill="var(--nuphos-series-2)"/></svg></div>
<button id="go" class="nx-btn primary" style="height:60px;width:100%" onclick="nuphos.sendPrompt('Break this down by region')">Break down by region</button>"""
    private fun reply(html: String = page) = "Here is the chart.\n\n```nuphos-visualize\n$html\n```\n\nDone."

    private fun show(text: String, streaming: Boolean = false, onPrompt: (String) -> Unit = {}) = compose.setContent {
        NuphosTheme {
            CompositionLocalProvider(LocalVisualizePrompt provides onPrompt) {
                Box(Modifier.fillMaxSize().padding(16.dp)) { MarkdownText(text, streaming = streaming) }
            }
        }
    }

    private fun awaitBlock() = compose.waitUntil(15_000) {
        compose.onAllNodesWithTag("visualize-block").fetchSemanticsNodes().isNotEmpty()
    }

    @Test fun completeBlockSizesToItsContentAndButtonsFillTheComposer() {
        val prompts = mutableListOf<String>()
        show(reply()) { prompts += it }
        awaitBlock()
        val density = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        // The page is about 372 dp tall (300 card + 60 button + padding), well above the 160 dp start.
        compose.waitUntil(15_000) {
            val h = compose.onNodeWithTag("visualize-block").fetchSemanticsNode().size.height
            h > 300 * density
        }
        compose.onNodeWithTag("visualize-block").performTouchInput { click(Offset(width / 2f, height - 20f)) }
        compose.waitUntil(5_000) { prompts.isNotEmpty() }
        assertEquals(listOf("Break this down by region"), prompts)
    }

    @Test fun streamingBlockStaysCodeUntilComplete() {
        val text = mutableStateOf(reply())
        compose.setContent {
            NuphosTheme { Box(Modifier.fillMaxSize().padding(16.dp)) { MarkdownText(text.value, streaming = true) } }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("visualize-block").assertDoesNotExist()
        compose.onNodeWithText("Weekly runs", substring = true).assertExists()
    }

    @Test fun oversizedPageFallsBackToCode() {
        show(reply("<p>" + "x".repeat(300_001) + "</p>"))
        compose.waitForIdle()
        compose.onNodeWithTag("visualize-block").assertDoesNotExist()
    }

    @Test fun otherLanguagesStayCode() {
        show("```html\n<p>plain</p>\n```")
        compose.waitForIdle()
        compose.onNodeWithTag("visualize-block").assertDoesNotExist()
        compose.onNodeWithText("<p>plain</p>", substring = true).assertExists()
    }

    private val chart = """<div class="nx-card"><b>Deploys per week</b> <span class="nx-muted">last 6 weeks</span>
<svg viewBox="0 0 300 120" width="100%" style="margin-top:8px">
<rect x="14" y="40" width="30" height="70" rx="4" fill="var(--nuphos-series-1)"/><rect x="62" y="20" width="30" height="90" rx="4" fill="var(--nuphos-series-2)"/>
<rect x="110" y="55" width="30" height="55" rx="4" fill="var(--nuphos-series-3)"/><rect x="158" y="10" width="30" height="100" rx="4" fill="var(--nuphos-series-4)"/>
<rect x="206" y="65" width="30" height="45" rx="4" fill="var(--nuphos-series-5)"/><rect x="254" y="35" width="30" height="75" rx="4" fill="var(--nuphos-series-6)"/></svg></div>
<div style="display:flex;gap:8px;margin-top:8px"><button class="nx-btn primary" onclick="nuphos.sendPrompt('Break this down by region')">Break down by region</button>
<button class="nx-btn" onclick="nuphos.insertPrompt('Compare with last month')">Compare</button></div>"""

    private fun capture(name: String, dark: Boolean) {
        val text = "Here is the weekly picture.\n\n```nuphos-visualize\n$chart\n```\n\nTell me which cut you want next."
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                androidx.compose.material3.Surface(Modifier.fillMaxSize()) { Box(Modifier.padding(start = 16.dp, end = 16.dp, top = 56.dp)) { MarkdownText(text) } }
            }
        }
        awaitBlock()
        val density = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        compose.waitUntil(15_000) { compose.onNodeWithTag("visualize-block").fetchSemanticsNode().size.height > 120 * density }
        Thread.sleep(1500)
        compose.waitForIdle()
        val inst = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        if (androidx.test.platform.app.InstrumentationRegistry.getArguments().getString("captureSynthetic") != "true") return
        val file = java.io.File(inst.targetContext.getExternalFilesDir(null), "$name.png")
        file.outputStream().use { inst.uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun chartLight() = capture("visualize-light", dark = false)
    @Test fun chartDark() = capture("visualize-dark", dark = true)
}
