package ai.nuphos.android.livevoice

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveVoiceRouteTest {
    private val earpiece = LiveVoiceDevice(1, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
    private val speaker = LiveVoiceDevice(2, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
    private val wired = LiveVoiceDevice(3, AudioDeviceInfo.TYPE_WIRED_HEADSET)
    private val bluetooth = LiveVoiceDevice(4, AudioDeviceInfo.TYPE_BLUETOOTH_SCO)

    private var devices = listOf(earpiece, speaker)
    private val selected = mutableListOf<Int>()
    private var select: (Int) -> Boolean = { true }
    private val scheduled = ArrayDeque<() -> Unit>()
    private var gaveUp = 0
    private val route = LiveVoiceRoute({ devices }, { selected += it; select(it) }, { scheduled += it }, { gaveUp++ })

    /** Runs what was left for later, at most [times] times; returns how many ran. */
    private fun runScheduled(times: Int = 100): Int {
        var ran = 0
        while (ran < times) { (scheduled.removeFirstOrNull() ?: break)(); ran++ }
        return ran
    }

    @Test fun `removing the headset in use moves the call to the speaker`() {
        devices = listOf(earpiece, speaker, wired)
        route.choose()
        devices = listOf(earpiece, speaker)
        assertTrue(route.afterRemoval(setOf(wired.id)))
        assertEquals(listOf(wired.id, speaker.id), selected)
    }

    @Test fun `a device still listed while it is being removed is not chosen again`() {
        devices = listOf(earpiece, speaker, wired)
        route.choose()
        assertTrue(route.afterRemoval(setOf(wired.id)))
        assertEquals(listOf(wired.id, speaker.id), selected)
    }

    @Test fun `another connected headset takes over before the speaker`() {
        devices = listOf(speaker, bluetooth, wired)
        route.choose()
        devices = listOf(speaker, wired)
        assertTrue(route.afterRemoval(setOf(bluetooth.id)))
        devices = listOf(speaker)
        assertTrue(route.afterRemoval(setOf(wired.id)))
        assertEquals(listOf(bluetooth.id, wired.id, speaker.id), selected)
    }

    @Test fun `removing a device the call does not use changes nothing`() {
        devices = listOf(speaker, bluetooth, wired)
        route.choose()
        assertTrue(route.afterRemoval(setOf(wired.id)))
        assertEquals(listOf(bluetooth.id), selected)
    }

    @Test fun `the call cannot go on when nothing can take over`() {
        devices = listOf(earpiece, wired)
        route.choose()
        devices = listOf(earpiece)
        assertFalse(route.afterRemoval(setOf(wired.id)))
    }

    @Test fun `the call cannot go on when the system refuses the next device`() {
        devices = listOf(speaker, wired)
        route.choose()
        select = { false }
        assertFalse(route.afterRemoval(setOf(wired.id)))
        select = { throw IllegalArgumentException("gone") }
        assertFalse(route.afterRemoval(setOf(wired.id)))
        assertTrue(route.release())
        assertFalse(route.release())
    }

    @Test fun `a headset connected during the call takes over from the speaker`() {
        route.choose()
        devices = listOf(earpiece, speaker, wired)
        route.afterConnection(setOf(wired))
        assertEquals(listOf(speaker.id, wired.id), selected)
    }

    @Test fun `a headset connected again takes the call back`() {
        val again = wired.copy(id = 5)
        devices = listOf(speaker, wired)
        route.choose()
        devices = listOf(speaker)
        assertTrue(route.afterRemoval(setOf(wired.id)))
        devices = listOf(speaker, again)
        route.afterConnection(setOf(again))
        assertEquals(listOf(wired.id, speaker.id, again.id), selected)
    }

    @Test fun `the last headset connected wins`() {
        devices = listOf(speaker, bluetooth)
        route.choose()
        devices = listOf(speaker, bluetooth, wired)
        route.afterConnection(setOf(wired))
        assertEquals(listOf(bluetooth.id, wired.id), selected)
    }

    @Test fun `the first report of every connected device changes nothing`() {
        route.choose()
        route.afterConnection(devices.toSet())
        assertEquals(listOf(speaker.id), selected)
        selected.clear()
        devices = listOf(speaker, bluetooth, wired)
        route.choose()
        route.afterConnection(devices.toSet())
        assertEquals(listOf(bluetooth.id), selected)
    }

    @Test fun `connecting a device a call cannot use changes nothing`() {
        val hdmi = LiveVoiceDevice(6, AudioDeviceInfo.TYPE_HDMI)
        devices = listOf(speaker, wired)
        route.choose()
        route.afterConnection(setOf(hdmi))
        devices = listOf(speaker, wired, hdmi)
        route.afterConnection(setOf(hdmi))
        assertEquals(listOf(wired.id), selected)
        assertEquals(0, scheduled.size)
    }

    @Test fun `the call stays on its device when the system refuses the new headset`() {
        route.choose()
        devices = listOf(speaker, wired, bluetooth)
        select = { false }
        route.afterConnection(setOf(wired))
        select = { throw IllegalArgumentException("gone") }
        route.afterConnection(setOf(bluetooth))
        assertEquals(listOf(speaker.id, wired.id, bluetooth.id), selected)
        assertTrue(route.afterRemoval(setOf(wired.id, bluetooth.id)))
    }

    @Test fun `a report that arrives after the call ended selects nothing`() {
        route.choose()
        route.release()
        devices = listOf(speaker, wired)
        route.afterConnection(setOf(wired))
        assertEquals(listOf(speaker.id), selected)
    }

    @Test fun `a headset the system lists a moment later still takes over`() {
        route.choose()
        route.afterConnection(setOf(wired))
        assertEquals(listOf(speaker.id), selected)
        devices = listOf(earpiece, speaker, wired)
        runScheduled()
        assertEquals(listOf(speaker.id, wired.id), selected)
        assertEquals(0, gaveUp)
    }

    @Test fun `a headset the system refuses at first is asked for again`() {
        route.choose()
        devices = listOf(speaker, wired)
        select = { false }
        route.afterConnection(setOf(wired))
        select = { throw IllegalArgumentException("gone") }
        runScheduled(1)
        select = { true }
        runScheduled()
        assertEquals(listOf(speaker.id, wired.id, wired.id, wired.id), selected)
        devices = listOf(speaker)
        assertTrue(route.afterRemoval(setOf(wired.id)))
        assertEquals(speaker.id, selected.last())
    }

    @Test fun `a headset removed before the call could use it is not chosen`() {
        route.choose()
        route.afterConnection(setOf(wired))
        assertEquals(1, scheduled.size)
        assertTrue(route.afterRemoval(setOf(wired.id)))
        devices = listOf(speaker, wired)
        assertEquals(1, runScheduled())
        assertEquals(listOf(speaker.id), selected)
        assertEquals(0, gaveUp)
    }

    @Test fun `a call that ended while waiting for a headset selects nothing`() {
        route.choose()
        route.afterConnection(setOf(wired))
        assertEquals(1, scheduled.size)
        assertTrue(route.release())
        devices = listOf(speaker, wired)
        assertEquals(1, runScheduled())
        assertEquals(listOf(speaker.id), selected)
        assertEquals(0, gaveUp)
    }

    @Test fun `a headset that never becomes usable leaves the call where it is`() {
        route.choose()
        route.afterConnection(setOf(wired))
        assertEquals(LiveVoiceRoute.RETRIES, runScheduled())
        assertEquals(1, gaveUp)
        devices = listOf(speaker, wired)
        assertEquals(0, runScheduled())
        assertEquals(listOf(speaker.id), selected)
    }

    @Test fun `a headset connected later is not replaced by one still waited for`() {
        route.choose()
        route.afterConnection(setOf(wired))
        devices = listOf(speaker, bluetooth)
        route.afterConnection(setOf(bluetooth))
        devices = listOf(speaker, wired, bluetooth)
        runScheduled()
        assertEquals(listOf(speaker.id, bluetooth.id), selected)
    }

    @Test fun `a headset taken when the device in use goes away is not asked for twice`() {
        devices = listOf(speaker, bluetooth)
        route.choose()
        route.afterConnection(setOf(wired))
        devices = listOf(speaker, wired)
        assertTrue(route.afterRemoval(setOf(bluetooth.id)))
        assertEquals(1, runScheduled())
        assertEquals(listOf(bluetooth.id, wired.id), selected)
    }
}
