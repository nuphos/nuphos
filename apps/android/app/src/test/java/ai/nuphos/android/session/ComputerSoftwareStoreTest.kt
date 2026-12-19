package ai.nuphos.android.session

import ai.nuphos.android.data.ComputerUpdate
import ai.nuphos.android.data.ComputerUpdate.Agent
import ai.nuphos.android.data.ComputerUpdate.Update
import ai.nuphos.android.data.NuphosApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The Runtimes page's software reads and Updates (#7042). */
class ComputerSoftwareStoreTest {
    private val old = Update("1.4.0", "1.5.0", listOf(Agent("claude", "2.0.1", "2.0.3")), listOf("all", "runtime", "claude"))
    private val a = SoftwareTarget("dev-a", "rt-a")
    private val b = SoftwareTarget("dev-b", "rt-b")

    private class Host(var reads: MutableMap<String, () -> Update?>) {
        val asked = mutableListOf<Pair<String, String>>()
        var refuse: Exception? = null
        var expired = 0
    }

    private fun store(host: Host, clock: () -> Long = { 1_000 }, current: () -> Boolean = { true }) = ComputerSoftwareStore(current,
        { id -> host.reads.getValue(id)() },
        { id, target -> host.refuse?.let { throw it }; host.asked += id to target },
        { host.expired++ }, clock)

    @Test fun aFailedOrEmptyReadKeepsWhatWasLastRead() = runBlocking {
        val host = Host(mutableMapOf("rt-a" to { old }, "rt-b" to { old }))
        val store = store(host)
        store.load(listOf(a, b))
        assertEquals(setOf("dev-a", "dev-b"), store.updates.keys)
        host.reads = mutableMapOf("rt-a" to { throw IllegalStateException("offline") }, "rt-b" to { null })
        store.load(listOf(a, b))
        assertEquals(mapOf("dev-a" to old, "dev-b" to old), store.updates)
        assertEquals(0, host.expired)
    }

    @Test fun anExpiredSessionSignsOut() = runBlocking {
        val host = Host(mutableMapOf("rt-a" to { throw NuphosApi.Failure.Unauthorized }))
        store(host).load(listOf(a))
        assertEquals(1, host.expired)
    }

    @Test fun aReadForAnotherAccountIsDropped() = runBlocking {
        val store = store(Host(mutableMapOf("rt-a" to { old })), current = { false })
        store.load(listOf(a))
        assertTrue(store.updates.isEmpty())
    }

    @Test fun updatingNuphosWaitsForItsVersion() = runBlocking {
        var now = 1_000L
        val host = Host(mutableMapOf("rt-a" to { old }))
        val store = store(host, { now })
        store.load(listOf(a))
        store.update(a, ComputerUpdate.RUNTIME)
        assertEquals(listOf("rt-a" to "runtime"), host.asked)
        assertEquals(ComputerUpdate.Restart("1.5.0", 1_000), store.restarts["dev-a"])
        assertFalse(store.settle())
        host.reads["rt-a"] = { old.copy(currentVersion = "1.5.0") }
        store.load(listOf(a))
        assertTrue(store.settle())
        assertTrue(store.restarts.isEmpty())
    }

    @Test fun aRestartThatNeverComesBackGivesUp() = runBlocking {
        var now = 1_000L
        val store = store(Host(mutableMapOf("rt-a" to { old })), { now })
        store.load(listOf(a))
        store.update(a, ComputerUpdate.RUNTIME)
        now += ComputerUpdate.RESTART_LIMIT_MS
        assertTrue(store.settle())
    }

    @Test fun aCliUpdateRestartsNothingAndReadsAgain() = runBlocking {
        val host = Host(mutableMapOf("rt-a" to { old }))
        val store = store(host)
        store.load(listOf(a))
        host.reads["rt-a"] = { old.copy(agents = listOf(Agent("claude", "2.0.1", "2.0.3", updating = true))) }
        store.update(a, "claude")
        assertTrue(store.restarts.isEmpty())
        assertEquals("claude", ComputerUpdate.updating(store.updates["dev-a"])?.id)
    }

    @Test fun aRefusalReachesTheSheetAndAnExpiredSessionCancels() = runBlocking {
        val host = Host(mutableMapOf("rt-a" to { old }))
        val store = store(host)
        store.load(listOf(a))
        host.refuse = IllegalStateException("forbidden")
        try { store.update(a, "claude"); fail() } catch (e: IllegalStateException) { assertEquals("forbidden", e.message) }
        host.refuse = NuphosApi.Failure.Unauthorized
        try { store.update(a, "claude"); fail() } catch (_: CancellationException) {}
        assertEquals(1, host.expired)
        assertTrue(store.restarts.isEmpty())
    }
}
