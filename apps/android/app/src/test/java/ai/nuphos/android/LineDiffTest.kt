package ai.nuphos.android

import ai.nuphos.android.model.DiffLine
import ai.nuphos.android.model.DiffLine.Kind.*
import org.junit.Assert.assertEquals
import org.junit.Test

class LineDiffTest {
    @Test fun marksKeptRemovedAndAddedLines() {
        assertEquals(
            listOf(DiffLine(Same, "Be brief."), DiffLine(Removed, "Watch CI."), DiffLine(Added, "Watch CI and releases."), DiffLine(Same, "Reply in English.")),
            DiffLine.between("Be brief.\nWatch CI.\nReply in English.", "Be brief.\nWatch CI and releases.\nReply in English."),
        )
    }

    @Test fun anEmptySideIsNoLinesAndCrlfIsOneBreak() {
        assertEquals(listOf(DiffLine(Added, "a"), DiffLine(Added, "b")), DiffLine.between("", "a\nb"))
        assertEquals(listOf(DiffLine(Same, "a"), DiffLine(Same, "b")), DiffLine.between("a\r\nb", "a\nb"))
    }

    @Test fun aHugeDiffFallsBackToRemovedThenAdded() {
        val old = (1..401).joinToString("\n") { "o$it" }
        val lines = DiffLine.between(old, "n")
        assertEquals(402, lines.size)
        assertEquals(401, lines.count { it.kind == Removed })
    }
}
