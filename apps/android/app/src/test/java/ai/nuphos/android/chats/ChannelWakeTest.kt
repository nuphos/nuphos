package ai.nuphos.android.chats

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.data.RuntimeHost
import ai.nuphos.android.ui.chats.ChannelWake
import org.junit.Assert.*
import org.junit.Test

/** Which Bot computer a post wakes first, as iOS `pausedBox` (ChannelView.swift:42-50). */
class ChannelWakeTest {
    private val runtimes = listOf(AgentRuntime("local_rt", "claude-code", "Claude", "active", "local", local = RuntimeHost("box-1", "Box", false)))
    private fun box(state: String?, access: String? = "owner") =
        RuntimeDevice("box-1", "Box", false, RuntimeDevice.Box(state), "ok", null, null, null, access)

    @Test fun theOwnersPausedBoxIsWoken() {
        assertEquals("box-1", ChannelWake.pausedBox("offline", true, "local_rt", runtimes, listOf(box("paused")))?.id)
        assertEquals("box-1", ChannelWake.pausedBox(null, true, "local_rt", runtimes, listOf(box("paused", "manage")))?.id)
        // The Bot's owner resumes a Box it is shared with too (#7535).
        assertEquals("box-1", ChannelWake.pausedBox("offline", true, "local_rt", runtimes, listOf(box("paused", "use")))?.id)
    }

    @Test fun anythingElseIsNot() {
        // Up already, or not the viewer's Bot.
        assertNull(ChannelWake.pausedBox("online", true, "local_rt", runtimes, listOf(box("paused"))))
        assertNull(ChannelWake.pausedBox("busy", true, "local_rt", runtimes, listOf(box("paused"))))
        assertNull(ChannelWake.pausedBox("offline", false, "local_rt", runtimes, listOf(box("paused"))))
        // A Box that is running, or a computer that isn't a Box.
        assertNull(ChannelWake.pausedBox("offline", true, "local_rt", runtimes, listOf(box("running"))))
        assertNull(ChannelWake.pausedBox("offline", true, "local_rt", runtimes, listOf(box(null).copy(box = null))))
        // Not read yet, or the Bot's runtime isn't on a device.
        assertNull(ChannelWake.pausedBox("offline", true, "local_rt", null, listOf(box("paused"))))
        assertNull(ChannelWake.pausedBox("offline", true, "local_rt", runtimes, null))
        assertNull(ChannelWake.pausedBox("offline", true, "managed_rt", runtimes, listOf(box("paused"))))
        assertNull(ChannelWake.pausedBox("offline", true, null, runtimes, listOf(box("paused"))))
    }
}
