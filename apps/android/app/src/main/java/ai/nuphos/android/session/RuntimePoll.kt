package ai.nuphos.android.session

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.ComputerPresence
import ai.nuphos.android.data.RuntimeDevice

/**
 * What Home's periodic refresh reads, as iOS's poll does (#5432, #5538). Only while no runtime is usable.
 * A Box creating, connecting or running is on its way: the runtimes are read again until one is usable,
 * whether or not its host is online, so a host that comes back is seen. Only the devices decide, so a
 * failed first listing is retried too. The devices are read while a Box is on its way, or while they were
 * never read. With no Box on its way nothing is awaited, and with a usable runtime nothing is read.
 */
object RuntimePoll {
    data class Reads(val runtimes: Boolean, val devices: Boolean)

    private val onItsWay = setOf("creating", "connecting", "running")

    /** `devices`: null until a device listing answers. */
    fun reads(runtimes: List<AgentRuntime>?, devices: List<RuntimeDevice>?): Reads {
        if (HomeCreation.canStart(runtimes)) return Reads(runtimes = false, devices = false)
        val waiting = devices.orEmpty().any { it.box?.state in onItsWay }
        return Reads(runtimes = waiting, devices = waiting || devices == null)
    }

    /**
     * The label of the Box still coming up while the workspace has no runtime. A device listing that
     * answered decides, so a Box paused, deleted or with its host down clears it; only one that failed
     * keeps the last answer. A workspace with runtimes, or a failed catalog, has none.
     */
    fun startingBox(catalog: List<AgentRuntime>?, devices: List<RuntimeDevice>?, previous: String?): String? = when {
        catalog?.isEmpty() != true -> null
        devices != null -> ComputerPresence.starting(devices)?.label
        else -> previous
    }
}
