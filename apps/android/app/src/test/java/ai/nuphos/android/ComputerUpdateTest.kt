package ai.nuphos.android

import ai.nuphos.android.data.ComputerUpdate
import ai.nuphos.android.data.ComputerUpdate.Agent
import ai.nuphos.android.data.ComputerUpdate.Restart
import ai.nuphos.android.data.ComputerUpdate.Update
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A computer's software and its Update, as iOS's `ComputerUpdate` (#7042). */
class ComputerUpdateTest {
    private val update = Update("1.4.0", "1.5.0", listOf(
        Agent("claude", "2.0.1", "2.0.3"), Agent("codex", "0.9.0", "0.9.0"), Agent("grok", "0.1.0", "0.2.0"),
    ), listOf("all", "runtime", "claude", "codex"))

    @Test fun grokUpdatesItselfSoItHasNoRow() {
        assertEquals(listOf("runtime", "claude", "codex"), ComputerUpdate.rows(update).map { it.id })
    }

    @Test fun outdatedOnlyWhenARowHasANewerVersion() {
        assertTrue(ComputerUpdate.outdated(update))
        assertFalse(ComputerUpdate.outdated(Update("1.5.0", "1.5.0", listOf(Agent("codex", "0.9.0", "0.9.0"), Agent("grok", "0.1.0", "0.2.0")))))
    }

    @Test fun onlyStableVersionsCompare() {
        assertTrue(ComputerUpdate.newer("1.10.0", "1.9.9"))
        assertFalse(ComputerUpdate.newer("1.9.9", "1.10.0"))
        assertFalse(ComputerUpdate.newer("1.5.0", "1.5.0"))
        assertFalse(ComputerUpdate.newer("1.6.0-beta.1", "1.5.0"))
        assertFalse(ComputerUpdate.newer("1.6.0", "dev"))
        assertFalse(ComputerUpdate.newer(null, "1.5.0"))
    }

    @Test fun anOlderBackendOffersNoUpdate() {
        val old = update.copy(targets = null)
        assertFalse(ComputerUpdate.individually(old, "claude"))
        assertTrue(ComputerUpdate.individually(update, "claude"))
        assertFalse(ComputerUpdate.individually(update, "grok"))
        assertFalse(ComputerUpdate.individually(null, "runtime"))
    }

    @Test fun thePagePollsOnlyListedComputersWithACliUpdating() {
        val running = update.copy(agents = listOf(Agent("claude", "2.0.1", "2.0.3", updating = true)))
        val updates = mapOf("a" to running, "b" to update, "gone" to running)
        assertEquals(listOf("a:claude"), ComputerUpdate.updating(updates, listOf("a", "b")))
        assertEquals("claude", ComputerUpdate.updating(running)?.id)
        assertNull(ComputerUpdate.updating(update))
    }

    @Test fun aRestartEndsOnItsVersionOrAfterFiveMinutes() {
        val restarts = mapOf("a" to Restart("1.5.0", 1_000), "b" to Restart("1.5.0", 1_000), "c" to Restart("1.5.0", 1_000), "d" to Restart("1.5.0", 1_000))
        val updates = mapOf("a" to update, "b" to update.copy(currentVersion = "1.5.0"), "c" to update)
        val now = 1_000 + ComputerUpdate.RESTART_LIMIT_MS - 1
        // Still on the old version, back on the new one, and away without a read.
        assertEquals(setOf("a", "c", "d"), ComputerUpdate.restarting(restarts, updates, now).keys)
        assertEquals(emptySet<String>(), ComputerUpdate.restarting(restarts, updates, 1_000 + ComputerUpdate.RESTART_LIMIT_MS).keys)
    }

    @Test fun decodesRuntimeUpdateAndSkipsWhatItCannotRead() {
        val status = Json.parseToJsonElement("""{"online":true,"runtimeUpdate":{"currentVersion":"1.4.0","latestVersion":"1.5.0",
            "agents":[{"provider":"claude","currentVersion":"2.0.1","latestVersion":"2.0.3","updating":true,"error":null},
                      {"provider":"","currentVersion":"1"},{"currentVersion":"1"},
                      {"provider":"codex","currentVersion":null,"error":"npm failed"}],
            "targets":["all","runtime","claude",3]}}""").jsonObject
        val decoded = ComputerUpdate.decode(status)
        assertEquals("1.4.0", decoded?.currentVersion)
        assertEquals(listOf(Agent("claude", "2.0.1", "2.0.3", true, null), Agent("codex", null, null, false, "npm failed")), decoded?.agents)
        assertEquals(listOf("all", "runtime", "claude"), decoded?.targets)
        assertNull(ComputerUpdate.decode(Json.parseToJsonElement("""{"online":false}""").jsonObject))
        assertNull(ComputerUpdate.decode(Json.parseToJsonElement("""{"runtimeUpdate":{"currentVersion":"1.4.0"}}""").jsonObject)!!.targets)
    }
}
