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

    @Test fun aComputerStillStartingAMinuteInOffersContinue() {
        assertEquals(60_000L, FreeComputerClaim.SLOW_AFTER_MS)
        assertTrue("Continue is offered before the no-computer limit gives up",
            FreeComputerClaim.SLOW_AFTER_MS < FreeComputerClaim.NO_COMPUTER_LIMIT_MS)
        // A listed free computer that is still starting is never Failed, so only this lets the page go on.
        assertEquals(Step.Wait, FreeComputerClaim.step(listOf(box("free", state = "creating")), emptyList(), 600_000))
        assertFalse(FreeComputerClaim.slow(59_999, ready = false, failed = false))
        assertTrue(FreeComputerClaim.slow(60_000, ready = false, failed = false))
        assertTrue(FreeComputerClaim.slow(600_000, ready = false, failed = false))
    }

    @Test fun aReadyOrFailedComputerIsNotSlow() {
        assertFalse(FreeComputerClaim.slow(120_000, ready = true, failed = false))
        assertFalse(FreeComputerClaim.slow(120_000, ready = false, failed = true))
    }

    @Test fun otherBoxesFailOnlyWhenAllAreInError() {
        assertEquals(Step.Wait, FreeComputerClaim.step(listOf(box("a", "A", "error"), box("b", "B", "creating")), emptyList(), 200_000))
        assertEquals(Step.Failed, FreeComputerClaim.step(listOf(box("a", "A", "error"), box("b", "B", "error")), emptyList(), 0))
    }
}
