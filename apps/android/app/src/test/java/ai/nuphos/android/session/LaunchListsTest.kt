package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.Team
import java.time.Instant
import org.junit.Assert.*
import org.junit.Test

class LaunchListsTest {
    private class Memory : LaunchLists.Store {
        val values = linkedMapOf<String, String>()
        override fun read(key: String) = values[key]
        override fun write(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
        override fun keys() = values.keys.toSet()
    }

    private val memory = Memory()
    private var now = 1_000L
    private val lists = LaunchLists(memory) { now++ }
    private val team = Team("team-a", "Example Labs")

    private fun row(id: String, kind: String? = null) = AgentConversation(
        sessionId = id, teamId = team.id, title = "Row $id", kind = kind,
        lastActiveAt = Instant.parse("2026-11-01T00:00:00Z"),
    )

    @Test fun keepsTheListsThroughARoundTrip() {
        val kept = LaunchLists.Lists(team, listOf(row("task")), listOf(row("chat", "channel")), listOf(row("bot")))
        lists.remember("token-a", kept)
        val read = lists.read("token-a")!!
        assertEquals(team, read.team)
        assertEquals(kept.conversations, read.conversations)
        assertEquals(kept.channels, read.channels)
        assertEquals(kept.bots, read.bots)
    }

    @Test fun anotherAccountNeverOpensOnThem() {
        lists.remember("token-a", LaunchLists.Lists(team, listOf(row("task"))))
        assertNull(lists.read("token-b"))
    }

    @Test fun neverStoresTheToken() {
        lists.remember("synthetic-secret-token", LaunchLists.Lists(team, listOf(row("task"))))
        assertFalse(memory.values.keys.any { it.contains("synthetic-secret-token") })
        assertFalse(memory.values.values.any { it.contains("synthetic-secret-token") })
    }

    @Test fun keepsAsManyRowsAsOneListingReads() {
        val many = (0 until 250).map { row("r$it") }
        lists.remember("token-a", LaunchLists.Lists(team, many, many, many))
        val read = lists.read("token-a")!!
        assertEquals(LaunchLists.TASK_ROWS, read.conversations!!.size)
        assertEquals(LaunchLists.CHAT_ROWS, read.channels!!.size)
        assertEquals(LaunchLists.CHAT_ROWS, read.bots!!.size)
        assertEquals("the newest rows are kept", "r0", read.conversations.first().sessionId)
    }

    @Test fun onlyTheLoginsUsedLastAreKept() {
        (0..LaunchLists.ACCOUNTS).forEach { lists.remember("token-$it", LaunchLists.Lists(team, listOf(row("task")))) }
        assertEquals(LaunchLists.ACCOUNTS, memory.values.size)
        assertNull("the oldest is dropped", lists.read("token-0"))
        assertNotNull(lists.read("token-${LaunchLists.ACCOUNTS}"))
    }

    @Test fun otherValuesInTheStoreAreNeverDropped() {
        memory.values["nuphos.workspace.lastTeamId"] = "team-a"
        (0..LaunchLists.ACCOUNTS).forEach { lists.remember("token-$it", LaunchLists.Lists(team, listOf(row("task")))) }
        assertEquals("team-a", memory.values["nuphos.workspace.lastTeamId"])
        assertEquals(LaunchLists.ACCOUNTS, memory.values.keys.count { it.startsWith(LaunchLists.KEY_PREFIX) })
    }

    @Test fun forgetDropsOnlyThatAccount() {
        lists.remember("token-a", LaunchLists.Lists(team, listOf(row("task"))))
        lists.remember("token-b", LaunchLists.Lists(team, listOf(row("task"))))
        lists.forget("token-a")
        assertNull(lists.read("token-a"))
        assertNotNull(lists.read("token-b"))
    }

    @Test fun anUnreadableRecordIsANormalLaunch() {
        lists.remember("token-a", LaunchLists.Lists(team, listOf(row("task"))))
        memory.values.keys.forEach { memory.values[it] = "{not json" }
        assertNull(lists.read("token-a"))
    }
}
