package ai.nuphos.android.session

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice

/**
 * What the cloud tour's claim page makes of one read of the new workspace's computers (#5679).
 * As iOS `FreeComputerClaim`: the models only, so unit tests check it without the app.
 */
object FreeComputerClaim {
    /**
     * The label the backend gives the free Box when it creates a user's first team.
     * It is data from the server, not copy, so it is matched as written and never localized.
     */
    const val LABEL = "Computer 1"

    /** Milliseconds the page waits with no Box at all, or on reads that keep failing, before it gives up. */
    const val NO_COMPUTER_LIMIT_MS = 180_000L

    /**
     * Milliseconds after which a computer that is still starting is called slow: the page offers to
     * continue into the app while the computer keeps starting on its own. A listed Box that is still
     * starting never fails, so without this the page would wait on it indefinitely. As iOS `slowAfter`.
     */
    const val SLOW_AFTER_MS = 60_000L

    /**
     * Whether the page calls the start slow and offers Continue into the app, `startingMs` after the
     * computer started: only while it is neither ready nor failed.
     */
    fun slow(startingMs: Long, ready: Boolean, failed: Boolean): Boolean =
        !ready && !failed && startingMs >= SLOW_AFTER_MS

    sealed interface Step {
        /** OpenCode on this Box can be selected: the claim is done. */
        data class Ready(val runtime: AgentRuntime) : Step
        /** Read again shortly. */
        data object Wait : Step
        /** The free computer did not start: the page shows the failure and brings skip back. */
        data object Failed : Step
    }

    /** As iOS `RuntimeInstance.isSelectable`: active and not signed out. */
    private fun selectable(runtime: AgentRuntime) = runtime.status == "active" && runtime.signedIn != false

    /**
     * `devices` is `GET agent/devices?teamId=`; only those with a Box count. `elapsedMs` is the time
     * since the page started waiting.
     */
    fun step(devices: List<RuntimeDevice>, runtimes: List<AgentRuntime>, elapsedMs: Long): Step {
        val boxes = devices.filter { it.box != null }
        fun openCode(box: RuntimeDevice): AgentRuntime? {
            if (box.box?.state == "error") return null
            return runtimes.firstOrNull { it.provider == "opencode" && selectable(it) && it.local?.deviceId == box.id }
        }
        // Wait on the free computer itself once it is listed, so another computer's runtime is
        // not taken while it is still starting.
        boxes.firstOrNull { it.label == LABEL }?.let { computer ->
            if (computer.box?.state == "error") return Step.Failed
            return openCode(computer)?.let { Step.Ready(it) } ?: Step.Wait
        }
        boxes.firstNotNullOfOrNull(::openCode)?.let { return Step.Ready(it) }
        if (boxes.isEmpty()) return if (elapsedMs >= NO_COMPUTER_LIMIT_MS) Step.Failed else Step.Wait
        return if (boxes.all { it.box?.state == "error" }) Step.Failed else Step.Wait
    }
}
