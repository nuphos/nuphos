package ai.nuphos.android

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** Synthetic Markdown only. A lone `~` next to emphasis stays a tilde; `~~` still strikes through. */
class MarkdownTildeFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    private val reply = "**Moved** ~/notes and~/notes/archive\n\n*Size* about~3 GB to~5 GB\n\n**Plan** ~~old schedule~~ *kept*"

    private fun awaitText(value: String) {
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText(value, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** The rendered words of every text node, and the runs drawn with a line through them. */
    private fun rendered(): Pair<String, List<String>> {
        val texts = compose.onAllNodesWithText("", substring = true, useUnmergedTree = true).fetchSemanticsNodes()
            .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }
        val struck = texts.flatMap { text ->
            text.spanStyles.filter { it.item.textDecoration?.contains(TextDecoration.LineThrough) == true }
                .map { text.text.substring(it.start, it.end) }
        }
        return texts.joinToString("\n") { it.text } to struck
    }

    private fun assertTildesKept() {
        val (text, struck) = rendered()
        assertTrue("Lone tildes must stay as written, got: $text", "~/notes and~/notes/archive" in text)
        assertTrue("Lone tildes must stay as written, got: $text", "about~3 GB to~5 GB" in text)
        assertEquals("Only the double-tilde text is struck through", listOf("old schedule"), struck)
    }

    @Test fun loneTildeNextToEmphasisStaysPlainText() {
        compose.setContent { NuphosTheme { Box(Modifier.width(360.dp)) { MarkdownText(reply) } } }
        awaitText("old schedule")
        assertTildesKept()
    }

    @Test fun streamedLoneTildeStaysPlainText() {
        val text = mutableStateOf(reply.substringBefore("and~"))
        compose.setContent { NuphosTheme { Box(Modifier.width(360.dp)) { MarkdownText(text.value, streaming = true) } } }
        compose.runOnIdle { text.value = reply.substringBefore("~~old") }
        compose.runOnIdle { text.value = reply }
        awaitText("old schedule")
        assertTildesKept()
    }
}
