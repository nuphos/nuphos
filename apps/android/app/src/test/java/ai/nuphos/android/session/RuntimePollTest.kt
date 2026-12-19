package ai.nuphos.android.session

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice
import org.junit.Assert.assertEquals
import org.junit.Test

class RuntimePollTest {
    private val cloud = AgentRuntime("cloud", "codex", "Cloud", "active", "external")
    private fun box(state: String?, online: Boolean = false) =
        RuntimeDevice("box-1", "Studio Box", online, RuntimeDevice.Box(state), "unavailable", null, null, null)
    private val laptop = RuntimeDevice("laptop", "Laptop", true, null, "unavailable", null, null, null)
    private val both = RuntimePoll.Reads(runtimes = true, devices = true)
    private val nothing = RuntimePoll.Reads(runtimes = false, devices = false)

    @Test fun rereadsTheRuntimesWhileABoxIsOnItsWay() {
        for (state in listOf("creating", "connecting", "running")) for (online in listOf(false, true)) {
            val devices = listOf(laptop, box(state, online))
            // Not listed yet (or the first listing failed), none at all, or only unusable rows.
            assertEquals("A Box $state (online=$online) with no runtime listed yet must read the runtimes and devices again",
                both, RuntimePoll.reads(null, devices))
            assertEquals("A Box $state (online=$online) with no runtime must read the runtimes and devices again",
                both, RuntimePoll.reads(emptyList(), devices))
            for (row in listOf(cloud.copy(signedIn = false), cloud.copy(status = "disabled"), cloud.copy(deleting = true)))
                assertEquals("A Box $state with only an unusable runtime ($row) must read again", both, RuntimePoll.reads(listOf(row), devices))
        }
    }

    @Test fun doesNotReadTheRuntimesWithNoBoxOnItsWay() {
        val idle = RuntimePoll.Reads(runtimes = false, devices = false)
        for (devices in listOf(emptyList(), listOf(laptop), listOf(box("paused")), listOf(box(null)), listOf(laptop, box("deleted"))))
            assertEquals("No Box on its way ($devices) must read nothing", idle, RuntimePoll.reads(emptyList(), devices))
        // Devices never read: only they are read, to learn whether a Box is on its way.
        assertEquals(RuntimePoll.Reads(runtimes = false, devices = true), RuntimePoll.reads(emptyList(), null))
        assertEquals(RuntimePoll.Reads(runtimes = false, devices = true), RuntimePoll.reads(null, null))
    }

    @Test fun aBoxNoLongerOnItsWayIsNoLongerShownAsGettingReady() {
        // An empty workspace whose Box was creating, so "Studio Box" was getting ready.
        val shown = "Studio Box"
        for (devices in listOf(listOf(box("paused")), listOf(box("running", online = false)), emptyList(), listOf(laptop)))
            assertEquals("A listing with no Box on its way ($devices) must clear the getting-ready Box",
                null, RuntimePoll.startingBox(emptyList(), devices, shown))
        assertEquals(shown, RuntimePoll.startingBox(emptyList(), listOf(box("creating")), null))
        assertEquals(shown, RuntimePoll.startingBox(emptyList(), listOf(box("running", online = true)), null))
        // A failed device listing keeps the last answer; a workspace with runtimes has none.
        assertEquals(shown, RuntimePoll.startingBox(emptyList(), null, shown))
        assertEquals(null, RuntimePoll.startingBox(listOf(cloud), listOf(box("creating")), shown))
    }

    @Test fun leavesAUsableRuntimeAlone() {
        for (devices in listOf(null, emptyList(), listOf(box("creating")), listOf(box("running", online = true)))) {
            assertEquals("A usable runtime must read nothing ($devices)", nothing, RuntimePoll.reads(listOf(cloud), devices))
            assertEquals(nothing, RuntimePoll.reads(listOf(cloud.copy(signedIn = false), cloud.copy(id = "other")), devices))
        }
    }
}
