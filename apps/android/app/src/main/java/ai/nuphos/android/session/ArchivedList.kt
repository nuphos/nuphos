package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversation

/** The Archived list's rules, kept apart from the store so they can be checked without one. */
object ArchivedList {
    /** A failed read still shows the entry: the list behind it offers Retry. */
    fun showsEntry(rows: List<AgentConversation>, failed: Boolean) = rows.isNotEmpty() || failed

    /** A first page replaces the rows, a later one follows them. The server may repeat a row across pages. */
    fun merge(current: List<AgentConversation>, page: List<AgentConversation>, teamId: String, more: Boolean): List<AgentConversation> {
        val kept = if (more) current else emptyList()
        val seen = kept.map { it.sessionId }.toMutableSet()
        return kept + page.filter { (it.teamId ?: teamId) == teamId && seen.add(it.sessionId) }
    }

    /** Retry reads the page that failed: the next one when rows are already shown. */
    fun retriesNextPage(rows: List<AgentConversation>) = rows.isNotEmpty()
}
