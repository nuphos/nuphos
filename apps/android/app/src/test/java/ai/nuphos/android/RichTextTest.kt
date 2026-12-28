package ai.nuphos.android

import ai.nuphos.android.model.AttachmentRef
import ai.nuphos.android.model.RefKind
import ai.nuphos.android.model.TextSegment
import ai.nuphos.android.model.linkAttachmentRefs
import ai.nuphos.android.model.numberAttachments
import ai.nuphos.android.model.splitAtTables
import ai.nuphos.android.ui.components.tableAlignments
import androidx.compose.ui.text.style.TextAlign
import org.junit.Assert.assertEquals
import org.junit.Test

class RichTextTest {
    private val image = AttachmentRef(RefKind.Image, 1)
    private val video = AttachmentRef(RefKind.Video, 1)

    @Test
    fun imagesAndVideosAreNumberedSeparately() {
        assertEquals(
            listOf(image, null, video, AttachmentRef(RefKind.Image, 2)),
            numberAttachments(listOf("a.PNG", "notes.pdf", "b.mov", "c.jpg")),
        )
    }

    @Test
    fun onlyMatchedTokensOutsideCodeBecomeLinks() {
        assertEquals(
            "See [Image 1](#attachment:image:1), [Image #2] and `[Video #1]`\n```\n[Image #1]\n```\n[Video 1](#attachment:video:1)",
            linkAttachmentRefs("See [Image #1], [Image #2] and `[Video #1]`\n```\n[Image #1]\n```\n[Video #1]", listOf(image, video)),
        )
    }

    @Test
    fun tablesAreCutFromTheWordsAroundThem() {
        val table = "| Plan | Seats |\n| --- | ---: |\n| Pied | 4 |"
        assertEquals(
            listOf(TextSegment(false, "Before"), TextSegment(true, table), TextSegment(false, "After")),
            splitAtTables("Before\n\n$table\n\nAfter"),
        )
    }

    @Test
    fun codeAndMessagesWithDefinitionsStayWhole() {
        val fenced = "```\n| a | b |\n| - | - |\n```"
        val defined = "| a | b |\n| - | - |\n\n[x]: https://example.com"
        assertEquals(listOf(TextSegment(false, fenced)), splitAtTables(fenced))
        assertEquals(listOf(TextSegment(false, defined)), splitAtTables(defined))
    }

    @Test
    fun aFenceClosesOnlyOnItsOwnMarkAndLength() {
        val fenced = "````\n```\n| a | b |\n| - | - |\n[Image #1]\n```js\n````"
        assertEquals(listOf(TextSegment(false, fenced)), splitAtTables(fenced))
        assertEquals(fenced, linkAttachmentRefs(fenced, listOf(image)))
    }

    @Test
    fun backticksWithAnInlineCloseDoNotOpenAFence() {
        val line = "```x``` then [Image #1]"
        val table = "| a | b |\n| - | - |"
        assertEquals("```x``` then [Image 1](#attachment:image:1)", linkAttachmentRefs(line, listOf(image)))
        assertEquals(listOf(TextSegment(false, "```x```"), TextSegment(true, table)), splitAtTables("```x```\n$table"))
    }

    @Test
    fun columnsFollowTheDelimiterRow() {
        assertEquals(listOf(TextAlign.Start, TextAlign.Center, TextAlign.End), tableAlignments("| --- | :-: | --: |"))
    }
}
