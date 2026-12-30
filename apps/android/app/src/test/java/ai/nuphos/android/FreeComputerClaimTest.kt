package ai.nuphos.android

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.data.RuntimeHost
import ai.nuphos.android.session.FreeComputerClaim
import ai.nuphos.android.session.FreeComputerClaim.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The claim page's read of the new workspace's computers (#5679), as iOS `FreeComputerClaim`. */
class FreeComputerClaimTest {
    private fun box(id: String, label: String = "Computer 1", state: String? = "running") =
        RuntimeDevice(id, label, online = true, box = RuntimeDevice.Box(state), metricsStatus = "unavailable", cpuPercent = null, memory = null, disk = null)
    private fun desktop(id: String) =
        RuntimeDevice(id, "Laptop", online = true, box = null, metricsStatus = "unavailable", cpuPercent = null, memory = null, disk = null)
    private fun runtime(id: String, device: String, provider: String = "opencode", status: String = "active", signedIn: Boolean? = null) =
        AgentRuntime(id, provider, "OpenCode", status, "local", signedIn = signedIn, local = RuntimeHost(device, null, true))

    @Test fun noBoxWaitsThenFailsAtTheLimit() {
        assertEquals(Step.Wait, FreeComputerClaim.step(emptyList(), emptyList(), 0))
        assertEquals(Step.Wait, FreeComputerClaim.step(listOf(desktop("d")), listOf(runtime("r", "d")), 179_999))
        assertEquals(Step.Failed, FreeComputerClaim.step(emptyList(), emptyList(), FreeComputerClaim.NO_COMPUTER_LIMIT_MS))
    }

    @Test fun theFreeComputerIsReadyOnceItsOpenCodeIsSelectable() {
        val devices = listOf(box("b1"))
        assertEquals(Step.Wait, FreeComputerClaim.step(devices, emptyList(), 5_000))
        assertEquals(Step.Wait, FreeComputerClaim.step(devices, listOf(runtime("r", "b1", provider = "codex")), 5_000))
        assertEquals(Step.Wait, FreeComputerClaim.step(devices, listOf(runtime("r", "b1", status = "disabled")), 5_000))
        assertEquals(Step.Wait, FreeComputerClaim.step(devices, listOf(runtime("r", "b1", signedIn = false)), 5_000))
        val ready = runtime("r", "b1")
        assertEquals(Step.Ready(ready), FreeComputerClaim.step(devices, listOf(ready), 5_000))
    }

    @Test fun theFreeComputerIsWaitedOnBeforeAnotherBoxsRuntime() {
        val devices = listOf(box("other", label = "Computer 2"), box("free"))
        assertEquals(Step.Wait, FreeComputerClaim.step(devices, listOf(runtime("r", "other")), 5_000))
    }

    @Test fun theFreeComputerInErrorFails() {
        val devices = listOf(box("free", state = "error"), box("other", label = "Computer 2"))
        assertEquals(Step.Failed, FreeComputerClaim.step(devices, listOf(runtime("r", "other")), 5_000))
    }

    @Test fun withoutTheFreeComputerAnyBoxWithOpenCodeIsTaken() {
        val ready = runtime("r", "b2")
        val devices = listOf(box("b1", label = "Work", state = "error"), box("b2", label = "Home"))
        assertEquals(Step.Ready(ready), FreeComputerClaim.step(devices, listOf(runtime("x", "b1"), ready), 5_000))
    }

    @Test fun otherBoxesFailOnlyWhenAllAreInError() {
        assertEquals(Step.Wait, FreeComputerClaim.step(listOf(box("a", "A", "error"), box("b", "B", "creating")), emptyList(), 200_000))
        assertEquals(Step.Failed, FreeComputerClaim.step(listOf(box("a", "A", "error"), box("b", "B", "error")), emptyList(), 0))
    }

    /** A way out: before the claim, and again whenever the computer or the first Bot fails. */
    @Test fun skipIsOfferedBeforeTheClaimAndAfterAFailure() {
        assertTrue("The free computer cannot be skipped before it is claimed",
            FreeComputerClaim.canSkip(claimed = false, claimFailed = false, createFailed = false))
        assertFalse("Skip stays while the claim or the Bot's creation is under way",
            FreeComputerClaim.canSkip(claimed = true, claimFailed = false, createFailed = false))
        assertTrue("A computer that did not start leaves no way out",
            FreeComputerClaim.canSkip(claimed = true, claimFailed = true, createFailed = false))
        assertTrue("A first Bot that could not be created leaves no way out",
            FreeComputerClaim.canSkip(claimed = true, claimFailed = false, createFailed = true))
    }
}
