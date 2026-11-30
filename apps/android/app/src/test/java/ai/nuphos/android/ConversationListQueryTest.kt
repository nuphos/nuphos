package ai.nuphos.android

import ai.nuphos.android.data.NuphosApi
import org.junit.Assert.*
import org.junit.Test

/** The Agents list matches iOS: own chats, recent activity first, archived excluded. */
class ConversationListQueryTest {
    @Test fun agentsListUsesTheFixedIosSelectors() {
        val query = NuphosApi.conversationQuery("team", cursor = "opaque-server-cursor", search = "needle").toMap()
        assertEquals("activity", query["sort"])
        assertEquals("mine", query["scope"])
        assertEquals("exclude", query["archived"])
        assertEquals("opaque-server-cursor", query["cursor"])
        assertEquals("needle", query["search"])
    }

    /** The Archived list, as iOS #4993: only archived rows, the most recently archived first, 30 a page. */
    @Test fun archivedListReadsOnlyTheUsersArchivedRows() {
        val first = NuphosApi.conversationQuery("team", archived = true)
        assertEquals(listOf("teamId" to "team", "limit" to "30", "sort" to "archived", "scope" to "mine"), first)
        val next = NuphosApi.conversationQuery("team", cursor = "opaque-server-cursor", archived = true).toMap()
        assertEquals("opaque-server-cursor", next["cursor"])
        // `archived=exclude` would empty the list, whatever includeArchived says.
        assertNull(next["archived"])
        assertNull(NuphosApi.conversationQuery("team", includeArchived = true, archived = true).toMap()["archived"])
    }
}
