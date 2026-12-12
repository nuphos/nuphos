package ai.nuphos.android.session

import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.Words
import java.time.Instant

/** A bounded, iterative forest over the authorized, loaded page only. No detail fetches. */
object ConversationNesting {
    enum class Section(val title: String) { Mine("My tasks"), Shared("Shared") }
    data class Row(
        val conversation: AgentConversation,
        val section: Section,
        val depth: Int,
        val threads: Int,
        val folded: Boolean,
        val hidden: List<AgentConversation> = emptyList(),
        val trail: List<Boolean> = emptyList(),
        /** The first family that asks nothing of the viewer, after those that do. */
        val divider: Boolean = false,
    )
    data class Result(val rows: List<Row>)

    const val PROJECT_PREFIX = "project:"
    const val NO_PROJECT = PROJECT_PREFIX + "none"

    private data class FamilyRank(val waiting: Boolean, val asks: Boolean, val activity: Instant)

    /**
     * With [attention], the top-level rows are ordered as Desktop's Tasks: a family with an
     * open question first, then by the newest activity anywhere in it, and the families that
     * need the viewer before a divider and the rest.
     */
    fun nest(
        conversations: List<AgentConversation>,
        folded: Set<String> = emptySet(), accountId: String? = null, groupSections: Boolean = true,
        attention: ((AgentConversation) -> Boolean)? = null,
    ): Result {
        val byFamily = attention != null
        fun familyRank(row: AgentConversation) = FamilyRank(row.isWaiting, attention?.invoke(row) == true, row.lastActiveAt)
        val rows = conversations.distinctBy { it.sessionId }
        val byId = rows.associateBy { it.sessionId }
        val parent = rows.associate { row ->
            val candidate = row.parentSessionId?.let(byId::get)
            row.sessionId to candidate?.takeIf {
                it.sessionId != row.sessionId && (it.teamId == row.teamId || it.isProject)
            }?.sessionId
        }.toMutableMap()
        // Break one edge per cycle. Each node is visited at most once, including deep chains.
        val done = mutableSetOf<String>()
        for (row in rows) {
            val path = mutableSetOf<String>()
            var id: String? = row.sessionId
            while (id != null && id !in done) {
                if (!path.add(id)) { parent[id] = null; break }
                id = parent[id]
            }
            done.addAll(path)
        }
        val children = rows.groupBy { parent[it.sessionId] }
        val sections = mutableMapOf<String, Section>()
        val depths = mutableMapOf<String, Int>()
        val order = mutableListOf<AgentConversation>()
        val stack = ArrayDeque<AgentConversation>()
        children[null].orEmpty().asReversed().forEach(stack::addLast)
        while (stack.isNotEmpty()) {
            val row = stack.removeLast()
            val p = parent[row.sessionId]
            sections[row.sessionId] = when {
                row.isOwner == true || (row.isOwner == null && (row.owner == null || row.owner.id == accountId)) -> Section.Mine
                else -> Section.Shared
            }
            // Cross-section children remain visible roots in their own section.
            if (groupSections && p != null && sections[p] != sections[row.sessionId]) parent[row.sessionId] = null
            children[row.sessionId].orEmpty().asReversed().forEach(stack::addLast)
        }
        // Rebuild after cross-section cuts: newly promoted roots retain source order,
        // rather than their former parent's position in the first traversal.
        val finalChildren = rows.groupBy { parent[it.sessionId] }
        finalChildren[null].orEmpty().asReversed().forEach(stack::addLast)
        while (stack.isNotEmpty()) {
            val row = stack.removeLast()
            depths[row.sessionId] = parent[row.sessionId]?.let { depths.getValue(it) + 1 } ?: 0
            order += row
            finalChildren[row.sessionId].orEmpty().asReversed().forEach(stack::addLast)
        }
        val counts = mutableMapOf<String, Int>()
        val familyRanks = mutableMapOf<String, FamilyRank>()
        for (row in order.asReversed()) {
            val id = row.sessionId
            val p = parent[id] ?: continue
            if (byFamily) {
                val child = familyRanks[id] ?: familyRank(row)
                val ancestor = byId.getValue(p)
                val rank = familyRanks[p] ?: familyRank(ancestor)
                familyRanks[p] = FamilyRank(rank.waiting || child.waiting, rank.asks || child.asks, maxOf(rank.activity, child.activity))
            }
            counts[p] = (counts[p] ?: 0) + 1 + (counts[row.sessionId] ?: 0)
        }
        val hiddenRoot = mutableMapOf<String, String>()
        val hiddenChildren = mutableMapOf<String, MutableList<AgentConversation>>()
        val trails = mutableMapOf<String, List<Boolean>>()
        val visible = mutableListOf<Row>()
        var divider: String? = null
        if (byFamily) {
            val rank = { row: AgentConversation -> familyRanks[row.sessionId] ?: familyRank(row) }
            val sorted = finalChildren[null].orEmpty().sortedWith(
                compareByDescending<AgentConversation> { rank(it).waiting }.thenByDescending { rank(it).activity },
            )
            val (asking, rest) = sorted.partition { rank(it).asks }
            if (asking.isNotEmpty()) divider = rest.firstOrNull()?.sessionId
            val roots = asking + rest
            order.clear()
            roots.asReversed().forEach(stack::addLast)
            while (stack.isNotEmpty()) {
                val row = stack.removeLast()
                order += row
                finalChildren[row.sessionId].orEmpty().asReversed().forEach(stack::addLast)
            }
        }
        for (row in order) {
            val id = row.sessionId
            val p = parent[id]
            trails[id] = if (p == null) emptyList() else
                (trails[p].orEmpty() + (finalChildren[p]?.lastOrNull()?.sessionId != id)).take(4)
            val foldedRoot = hiddenRoot[p] ?: p?.takeIf { it in folded }
            if (foldedRoot != null) {
                hiddenRoot[id] = foldedRoot
                hiddenChildren.getOrPut(foldedRoot) { mutableListOf() }.add(row)
                continue
            }
            visible += Row(row, sections.getValue(id), depths.getValue(id), counts[id] ?: 0, id in folded, trail = trails[id].orEmpty(), divider = id == divider)
        }
        val displayed = if (groupSections) Section.entries.flatMap { section -> visible.filter { it.section == section } } else visible
        return Result(displayed.map { it.copy(hidden = hiddenChildren[it.conversation.sessionId].orEmpty()) })
    }
    /**
     * Desktop's `withProjects`: with any Task in a folder, one row per folder, in list order,
     * then No project for the rest. A thread stays under its parent; every other Task goes
     * under its project. With no folder at all the list stays as it was.
     */
    fun withProjects(tasks: List<AgentConversation>, noProject: String): List<AgentConversation> {
        val paths = tasks.mapNotNull { it.workspace?.path?.takeIf(String::isNotEmpty) }.distinct()
        if (paths.isEmpty()) return tasks
        val listed = tasks.mapTo(mutableSetOf()) { it.sessionId }
        val nested = tasks.map { task ->
            if (task.parentSessionId != null && task.parentSessionId in listed) task
            else task.copy(parentSessionId = task.workspace?.path?.takeIf(String::isNotEmpty)?.let { PROJECT_PREFIX + it } ?: NO_PROJECT)
        }
        val loose = nested.any { it.parentSessionId == NO_PROJECT }
        return paths.map { AgentConversation(sessionId = PROJECT_PREFIX + it, title = projectName(it)) } +
            (if (loose) listOf(AgentConversation(sessionId = NO_PROJECT, title = noProject)) else emptyList()) + nested
    }

    /** A folder's last component, as Desktop names a project. */
    fun projectName(path: String): String = path.split('/', '\\').lastOrNull { it.isNotEmpty() } ?: path

    /** Only visible folded roots retain hidden rows, so total retained descendants stays O(n). */
    fun status(row: Row, label: (AgentConversation) -> String?): String? {
        // Labels are in the app's language, so they rank by the same words, not English.
        val waiting = Words(R.string.agent_needs_your_input)
        val running = Words(R.string.convtext_status_running)
        val paused = Words(R.string.convtext_status_paused)
        val background = Words(R.string.convtext_status_background_tools)
        return (sequenceOf(row.conversation) + row.hidden.asSequence())
            .mapNotNull {
                when {
                    it.isWaiting -> waiting
                    else -> label(it) ?: if (HistoryStatus.unread(it)) "Unread" else null
                }
            }
            .maxByOrNull { when (it) { waiting -> 5; running -> 4; paused -> 3; background -> 2; else -> 1 } }
    }

    /**
     * The Bot each loaded thread works for, matching iOS `ConversationNesting.botOwners`:
     * walks `parentSessionId` up through `rows` (with cycle protection) and maps every
     * non-Bot conversation dispatched by a Bot at any depth to that owning Bot's session ID.
     */
    fun botOwners(rows: List<AgentConversation>): Map<String, String> {
        val byId = LinkedHashMap<String, AgentConversation>(rows.size)
        for (row in rows) byId.putIfAbsent(row.sessionId, row)
        val owners = mutableMapOf<String, String>()
        for (row in rows) {
            if (row.isBot) continue
            val seen = mutableSetOf(row.sessionId)
            var next = row.parentSessionId
            while (next != null && seen.add(next)) {
                val up = byId[next] ?: break
                if (up.isBot) {
                    owners[row.sessionId] = next
                    break
                }
                next = up.parentSessionId
            }
        }
        return owners
    }

    /**
     * What Tasks lists, matching iOS `AgentStore.listedConversations` (#6551):
     * excludes Bots and any thread dispatched by a Bot at any ancestor depth.
     */
    fun listedTasks(
        conversations: List<AgentConversation>,
        bots: List<AgentConversation>,
    ): List<AgentConversation> {
        val owners = botOwners(conversations + bots)
        return conversations.filter { !it.isBot && owners[it.sessionId] == null }
    }

    /**
     * Unread Tasks that ask for the viewer, matching iOS `AgentStore.unreadTaskCount`:
     * counts owned unread Tasks in [listedTasks] (which excludes Bots, Bot-dispatched threads
     * at any depth, channels, and archived rows) while also excluding the conversation currently
     * open on screen ([readingSessionId]) and Tasks waiting on an open question (counted in the
     * Inbox badge instead).
     */
    fun unreadTaskCount(
        conversations: List<AgentConversation>,
        bots: List<AgentConversation>,
        teamId: String?,
        readingSessionId: String? = null,
    ): Int {
        if (teamId == null) return 0
        return listedTasks(conversations, bots).count { row ->
            row.sessionId != readingSessionId &&
                !row.isWaiting &&
                HistoryStatus.unread(row)
        }
    }

}
