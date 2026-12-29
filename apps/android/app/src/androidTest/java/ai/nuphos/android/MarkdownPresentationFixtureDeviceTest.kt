package ai.nuphos.android

import android.content.ClipboardManager
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

/** Synthetic Markdown only. This fixture does not read or change account data. */
class MarkdownPresentationFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val hint = "Swipe horizontally to see more columns"
    private val completeValue = "Complete instance name with enough words to wrap onto multiple lines"
    private val table = """
        | Instance | State | Region | Notes |
        | --- | --- | --- | --- |
        | $completeValue | Running | Fixture region | Final column value |
    """.trimIndent()

    private fun awaitText(value: String) {
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText(value, substring = true, useUnmergedTree = true)
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun assertFullValue(value: String) {
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(value, substring = true, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        assertTrue("The cell must wrap instead of truncating", layouts.single().lineCount > 1)
        assertFalse("The complete value must fit in the cell", layouts.single().hasVisualOverflow)
        assertFalse("The last line must not be ellipsized", layouts.single().isLineEllipsized(layouts.single().lineCount - 1))
    }

    @Test fun wideTableWrapsCompleteCellsAndScrollsToLastColumn() {
        compose.setContent { NuphosTheme { Box(Modifier.width(300.dp).testTag("table-viewport")) { MarkdownText(table) } } }
        awaitText(completeValue)
        assertFullValue(completeValue)
        repeat(2) { compose.onNode(hasScrollAction()).performTouchInput { swipeLeft() } }
        val lastCell = compose.onNodeWithText("Final column value", substring = true).assertIsDisplayed()
        val viewport = compose.onNodeWithTag("table-viewport").fetchSemanticsNode().boundsInRoot
        val cellBounds = lastCell.fetchSemanticsNode().boundsInRoot
        assertTrue("The last cell must be fully visible after horizontal scrolling", cellBounds.left >= viewport.left && cellBounds.right <= viewport.right)
    }

    @Test fun streamingTableKeepsCompleteValuesAfterAppendAndReplacement() {
        val text = mutableStateOf(table.substringBefore("| $completeValue"))
        compose.setContent { NuphosTheme { Box(Modifier.width(300.dp)) { MarkdownText(text.value, streaming = true) } } }
        compose.runOnIdle { text.value = table }
        awaitText(completeValue)
        assertFullValue(completeValue)
        val replacement = "Replacement instance name that still needs several wrapped lines"
        compose.runOnIdle { text.value = table.replace(completeValue, replacement) }
        awaitText(replacement)
        assertFullValue(replacement)
        compose.onNodeWithText(completeValue, substring = true).assertDoesNotExist()
    }

    @Test fun tableLinkStillDispatchesThroughCallerHandler() {
        val opened = mutableListOf<String>()
        val content = "| Link | State | Region | Notes |\n| --- | --- | --- | --- |\n| [Open docs](https://example.com/docs) | Running | Fixture | None |"
        compose.setContent { NuphosTheme { Box(Modifier.width(300.dp)) { MarkdownText(content, onLink = { opened += it }) } } }
        awaitText("Open docs")
        val link = compose.onNodeWithText("Open docs", substring = true, useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        link.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val glyph = layouts.single().getBoundingBox(layouts.single().layoutInput.text.text.indexOf("Open docs"))
        link.performTouchInput { click(Offset(glyph.center.x, glyph.center.y)) }
        compose.runOnIdle { assertEquals(listOf("https://example.com/docs"), opened) }
    }

    @Test fun tableCellTextCanBeSelectedAndCopied() {
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        val clipboard = instrumentation.targetContext.getSystemService(ClipboardManager::class.java)
        compose.setContent { NuphosTheme { Box(Modifier.width(300.dp)) { MarkdownText("| Plan | Owner |\n| --- | --- |\n| Middleout | Richard |", selectable = true) } } }
        awaitText("Middleout")
        compose.onNodeWithText("Middleout", substring = true, useUnmergedTree = true).performTouchInput { longClick() }
        compose.waitForIdle()
        val meta = android.view.KeyEvent.META_CTRL_ON or android.view.KeyEvent.META_CTRL_LEFT_ON
        for (action in listOf(android.view.KeyEvent.ACTION_DOWN, android.view.KeyEvent.ACTION_UP)) {
            instrumentation.sendKeySync(android.view.KeyEvent(0, 0, action, android.view.KeyEvent.KEYCODE_C, 0, meta))
        }
        compose.waitForIdle()
        assertEquals("Middleout", clipboard.primaryClip?.getItemAt(0)?.text?.toString()?.trim())
    }

    @Test fun tableThatFitsHasNoSwipeHint() {
        compose.setContent { NuphosTheme { Box(Modifier.width(300.dp)) { MarkdownText("| Name |\n| --- |\n| Fixture |") } } }
        awaitText("Fixture")
        compose.onNodeWithText(hint).assertDoesNotExist()
    }

    @Test fun codeHeaderCopiesCompleteLongMultilineContent() {
        val code = "printf '%s' 'a synthetic command long enough to require horizontal scrolling in this narrow viewport'\nprintf done"
        compose.setContent { NuphosTheme { Box(Modifier.width(280.dp)) { MarkdownText("```sh\n$code\n```") } } }
        awaitText("sh")
        compose.onNodeWithContentDescription("Copy code").assertIsDisplayed().performClick()
        compose.runOnIdle {
            val context = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext
            val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            assertEquals(code, clipboard.primaryClip?.getItemAt(0)?.text?.toString()?.trimEnd())
        }
        compose.onNode(hasScrollAction()).performTouchInput { swipeLeft() }
        compose.onNodeWithContentDescription("Copy code").assertIsDisplayed()
    }

    @Test fun ordinaryParagraphHasNoTableSwipeHint() {
        compose.setContent { NuphosTheme { MarkdownText("Plain paragraph") } }
        awaitText("Plain paragraph")
        compose.onNodeWithText(hint).assertDoesNotExist()
    }

    @Test fun orderedListWritesItsNumbersAndKeepsLongOnesClearOfTheText() {
        compose.setContent { NuphosTheme { MarkdownText("1. First\n2. Second\n\nThen\n\n100. Late", compact = true) } }
        awaitText("Second")
        compose.onNodeWithText("1.", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("2.", useUnmergedTree = true).assertIsDisplayed()
        val number = compose.onNodeWithText("100.", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val text = compose.onNodeWithText("Late", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("A long number must not reach the text", number.right <= text.left)
    }

    @Test fun listMarkerSitsBesideItsTextOneIndentIn() {
        compose.setContent { NuphosTheme { Box(Modifier.width(300.dp)) { MarkdownText("1. First item", compact = true) } } }
        awaitText("First item")
        val marker = compose.onNodeWithText("1.", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val text = compose.onNodeWithText("First item", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val density = compose.density.density
        assertEquals(20f, (text.left - marker.left) / density, 0.5f)
        assertTrue("The marker must sit beside the first line", marker.top < text.bottom && marker.bottom > text.top)
    }

    @Test fun aCompactLinkWithoutAMarkKeepsTheRegularWeight() {
        compose.setContent { NuphosTheme { MarkdownText("Read [the notes](https://example.test/notes) first.", compact = true) } }
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText("the notes", substring = true, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val link = layouts.single().layoutInput.text.let { it.getLinkAnnotations(0, it.length) }.single().item.styles?.style
        // Only a chat post's links, which lead with a mark, turn medium and dotted.
        assertNull(link?.fontWeight)
    }
}
