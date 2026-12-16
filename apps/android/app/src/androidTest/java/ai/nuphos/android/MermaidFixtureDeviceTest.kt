package ai.nuphos.android

import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** Synthetic Mermaid replies only. Never reads or changes account data. */
class MermaidFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    private val reply = """
        Order flow:

        ```mermaid
        flowchart LR
          A[Order] --> B{Paid?}
          B -->|Yes| C[Pack]
          B -->|No| D[Remind]
          C --> E[Ship]
        ```

        Fallback check:

        ```mermaid
        flowchart LR
          A --> --> B[[[invalid
        ```
    """.trimIndent()

    @Test fun lightAndDarkRenderInlineFallbackAndFullscreen() {
        val dark = mutableStateOf(false)
        compose.setContent {
            NuphosTheme(darkTheme = dark.value) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .background(MaterialTheme.colorScheme.background)
                        .padding(16.dp),
                ) {
                    MarkdownText(reply, streaming = false)
                }
            }
        }

        // Wait for valid Mermaid SVG to render and invalid block to fall back to code block.
        compose.waitUntil(20_000) {
            compose.onAllNodesWithTag("mermaid-block").fetchSemanticsNodes().size == 1 &&
                compose.onAllNodesWithTag("mermaid-loading").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("markdown-code-block").fetchSemanticsNodes().size == 1
        }
        val density = InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        val blockHeight = compose.onNodeWithTag("mermaid-block").fetchSemanticsNode().size.height
        assertTrue("Expected mermaid block height >= 80dp, got $blockHeight", blockHeight >= 80 * density)
        capture("mermaid-inline-light")

        compose.onNodeWithTag("mermaid-expand").performClick()
        compose.waitUntil(15_000) {
            compose.onAllNodesWithTag("mermaid-fullscreen-close").fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("mermaid-fullscreen-loading").fetchSemanticsNodes().isEmpty()
        }
        capture("mermaid-fullscreen-light")
        compose.onNodeWithTag("mermaid-fullscreen-close").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("mermaid-fullscreen-dialog").fetchSemanticsNodes().isEmpty()
        }

        // Switch to Dark mode and confirm the inline card and fallback stay intact.
        dark.value = true
        compose.waitUntil(15_000) {
            compose.onAllNodesWithTag("mermaid-block").fetchSemanticsNodes().size == 1 &&
                compose.onAllNodesWithTag("mermaid-loading").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("markdown-code-block").fetchSemanticsNodes().size == 1
        }
        capture("mermaid-inline-dark")

        compose.onNodeWithTag("mermaid-expand").performClick()
        compose.waitUntil(15_000) {
            compose.onAllNodesWithTag("mermaid-fullscreen-close").fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("mermaid-fullscreen-loading").fetchSemanticsNodes().isEmpty()
        }
        capture("mermaid-fullscreen-dark")
        compose.onNodeWithTag("mermaid-fullscreen-close").performClick()
    }

    @Test fun streamingBlockStaysCodeUntilComplete() {
        val streaming = mutableStateOf(true)
        compose.setContent {
            NuphosTheme {
                Box(Modifier.fillMaxSize().padding(16.dp)) {
                    MarkdownText(reply, streaming = streaming.value)
                }
            }
        }
        compose.onAllNodesWithTag("mermaid-block").assertCountEquals(0)
        compose.onAllNodesWithTag("markdown-code-block").assertCountEquals(2)
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        // Let Chromium WebView composite its first rasterized SVG frame before taking the shot.
        Thread.sleep(750)
        compose.waitForIdle()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        @Suppress("DEPRECATION")
        val directory = File(context.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
