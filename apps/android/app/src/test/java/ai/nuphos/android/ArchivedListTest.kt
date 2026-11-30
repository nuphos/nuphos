package ai.nuphos.android

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.session.ArchivedList
import org.junit.Assert.*
import org.junit.Test

/** The Archived entry and its pages, as iOS #4993. */
class ArchivedListTest {
    private fun row(id: String, team: String? = "A") = AgentConversation(id, team, "Synthetic $id")

    @Test fun entryShowsWithAnArchivedRowOrAFailedRead() {
        assertFalse(ArchivedList.showsEntry(emptyList(), failed = false))
        assertTrue(ArchivedList.showsEntry(listOf(row("old")), failed = false))
        // A failed read cannot say there is nothing archived: the list behind the entry offers Retry.
        assertTrue(ArchivedList.showsEntry(emptyList(), failed = true))
        assertTrue(ArchivedList.showsEntry(listOf(row("old")), failed = true))
    }

    @Test fun firstPageReplacesAndLaterPagesFollowInServerOrder() {
        val first = ArchivedList.merge(listOf(row("stale")), listOf(row("c"), row("b")), "A", more = false)
        assertEquals(listOf("c", "b"), first.map { it.sessionId })
        val second = ArchivedList.merge(first, listOf(row("a")), "A", more = true)
        assertEquals(listOf("c", "b", "a"), second.map { it.sessionId })
    }

    @Test fun pagesDropRepeatedRowsAndAnotherTeamsRows() {
        val merged = ArchivedList.merge(listOf(row("c"), row("b")), listOf(row("b"), row("a"), row("a"), row("x", team = "B"), row("n", team = null)), "A", more = true)
        assertEquals(listOf("c", "b", "a", "n"), merged.map { it.sessionId })
    }

    @Test fun retryReadsThePageThatFailed() {
        assertFalse(ArchivedList.retriesNextPage(emptyList()))
        assertTrue(ArchivedList.retriesNextPage(listOf(row("old"))))
    }
}
