package ai.nuphos.android

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

/**
 * #6530: a web address in inline code opens on a tap, in the link colour. The renderer already links a
 * web address wherever it sits, code included; this keeps it so. Synthetic Markdown and a fictional address.
 */
class MessageLinkFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val url = "https://example.com/docs/setup"
    private val opened = mutableListOf<String>()

    private fun show(vararg texts: Pair<String, String>) {
        compose.setContent {
            NuphosTheme(darkTheme = false) {
                Column(Modifier.testTag("links").width(360.dp).background(MaterialTheme.colorScheme.background).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    texts.forEach { (kind, text) ->
                        when (kind) {
                            "bubble" -> MarkdownText(text, compact = true, onLink = { opened += it })
                            // A body with its own colour, as a question card sets one.
                            "tinted" -> MarkdownText(text, onLink = { opened += it }, bodyStyle = IosText.subheadline.copy(color = MaterialTheme.colorScheme.onSurfaceVariant))
                            else -> MarkdownText(text, onLink = { opened += it })
                        }
                    }
                }
            }
        }
    }

    private fun await(ending: String) =
        compose.waitUntil(5_000) { compose.onAllNodesWithText(ending, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }

    /** Taps the first character of [literal] in the text that ends with [ending]. */
    private fun tap(ending: String, literal: String) {
        await(ending)
        val node = compose.onAllNodesWithText(ending, substring = true, useUnmergedTree = true).onFirst()
        val layouts = mutableListOf<TextLayoutResult>()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val text = layouts.single().layoutInput.text.text
        val glyph = layouts.single().getBoundingBox(text.indexOf(literal).also { assertTrue("$literal not in $text", it >= 0) })
        node.performTouchInput { click(Offset(glyph.center.x, glyph.center.y)) }
        compose.waitForIdle()
    }

    private fun snapshot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureSynthetic") != "true") return
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        java.io.File(context.getExternalFilesDir(null), "$name.png").outputStream().use {
            compose.onNodeWithTag("links").captureToImage().asAndroidBitmap().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test fun aWebAddressInInlineCodeOpensInEveryBody() {
        show("chat" to "`$url` has the commands.", "bubble" to "`$url` lists every step.", "tinted" to "`$url` explains the first run.")
        val endings = listOf("has the commands.", "lists every step.", "explains the first run.")
        endings.forEach(::await)
        snapshot("code-link")
        for (ending in endings) {
            opened.clear()
            tap(ending, url)
            assertEquals("Tapping the code in \"$ending\"", listOf(url), opened)
        }
    }

    @Test fun plainCodeAndALinkLabelledWithCodeAreUnchanged() {
        show("chat" to "Run `npm install` first.", "bubble" to "Read [`the guide`](https://example.com/docs/guide) next.")
        tap("first.", "npm install")
        assertEquals(emptyList<String>(), opened)
        tap("next.", "the guide")
        assertEquals(listOf("https://example.com/docs/guide"), opened)
        snapshot("code-unchanged")
    }
}
