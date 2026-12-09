package ai.nuphos.android

import ai.nuphos.android.phone.PhoneRuntimeServiceCommand
import ai.nuphos.android.phone.PhoneRuntimeServiceCommands
import ai.nuphos.android.phone.PhoneRuntimeServiceLauncher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneRuntimeServiceCommandsTest {
    /**
     * Models the Android rule behind the crash: every startForegroundService must reach startForeground in
     * onStartCommand before the service is stopped from outside, or the app dies with
     * ForegroundServiceDidNotStartInTimeException. Start commands are delivered later, like the main looper does.
     */
    private class FakeAndroid(var refuseStarts: Boolean = false) : PhoneRuntimeServiceLauncher {
        val queued = ArrayDeque<String?>()
        var running = false
        var foreground = false
        var crash: String? = null
        private var lastStartId = 0
        private var awaitingForeground = 0

        override fun startForeground(stop: Boolean): Boolean {
            if (refuseStarts) return false
            queued.addLast(if (stop) PhoneRuntimeServiceCommands.ACTION_STOP_SERVICE else null)
            awaitingForeground++
            running = true
            return true
        }

        override fun stopService() {
            if (awaitingForeground > 0) crash = "stopService before startForeground"
            stopNow()
        }

        /** onStartCommand for each queued start, as [ai.nuphos.android.phone.PhoneRuntimeService] handles it. */
        fun deliver(runtimeActive: () -> Boolean, stopRuntime: () -> Unit = {}) {
            while (queued.isNotEmpty()) {
                val action = queued.removeFirst()
                val startId = ++lastStartId
                awaitingForeground--
                foreground = true
                when (PhoneRuntimeServiceCommands.command(action, runtimeActive())) {
                    PhoneRuntimeServiceCommand.KEEP_RUNNING -> Unit
                    PhoneRuntimeServiceCommand.STOP_RUNTIME -> stopRuntime()
                    // stopSelfResult(startId): ignored while a newer start is still queued.
                    PhoneRuntimeServiceCommand.STOP_SERVICE -> if (queued.isEmpty() && startId == lastStartId) stopNow()
                }
            }
        }

        fun tap(action: String) {
            queued.addLast(action)
            awaitingForeground++
            running = true
        }

        private fun stopNow() {
            running = false
            foreground = false
            awaitingForeground = 0
        }
    }

    @Test
    fun stopRightAfterStartReachesStartForegroundFirst() {
        val android = FakeAndroid()
        val commands = PhoneRuntimeServiceCommands(android)
        var active = true

        commands.runtimeStateChanged(running = true)
        active = false
        commands.runtimeStateChanged(running = false)
        android.deliver({ active })

        assertNull(android.crash)
        assertFalse(android.running)
    }

    @Test
    fun repeatedStartStopNeverStopsAServiceAwaitingStartForeground() {
        val android = FakeAndroid()
        val commands = PhoneRuntimeServiceCommands(android)
        var active = false

        repeat(25) {
            active = true
            commands.runtimeStateChanged(running = true)
            active = false
            commands.runtimeStateChanged(running = false)
        }
        assertNull(android.crash)
        android.deliver({ active })

        assertNull(android.crash)
        assertFalse(android.running)
    }

    @Test
    fun startAfterStopKeepsTheServiceRunning() {
        val android = FakeAndroid()
        val commands = PhoneRuntimeServiceCommands(android)
        var active = true

        commands.runtimeStateChanged(running = true)
        android.deliver({ active })
        active = false
        commands.runtimeStateChanged(running = false)
        active = true
        commands.runtimeStateChanged(running = true)
        android.deliver({ active })

        assertNull(android.crash)
        assertTrue(android.running)
        assertTrue(android.foreground)
    }

    @Test
    fun notificationStopStopsTheRuntimeThenTheService() {
        val android = FakeAndroid()
        val commands = PhoneRuntimeServiceCommands(android)
        var active = true
        var runtimeStops = 0
        val stopRuntime: () -> Unit = {
            runtimeStops++
            active = false
            commands.runtimeStateChanged(running = false)
        }

        commands.runtimeStateChanged(running = true)
        android.deliver({ active }, stopRuntime)
        android.tap(PhoneRuntimeServiceCommands.ACTION_STOP_RUNTIME)
        android.tap(PhoneRuntimeServiceCommands.ACTION_STOP_RUNTIME)
        android.deliver({ active }, stopRuntime)

        assertNull(android.crash)
        assertEquals(1, runtimeStops)
        assertFalse(android.running)
    }

    @Test
    fun stopWithoutAStartDoesNotStartTheService() {
        val android = FakeAndroid()
        val commands = PhoneRuntimeServiceCommands(android)

        commands.runtimeStateChanged(running = false)

        assertTrue(android.queued.isEmpty())
        assertFalse(android.running)
    }

    @Test
    fun refusedStopCommandFallsBackToStopService() {
        val android = FakeAndroid()
        val commands = PhoneRuntimeServiceCommands(android)

        commands.runtimeStateChanged(running = true)
        android.deliver({ true })
        android.refuseStarts = true
        commands.runtimeStateChanged(running = false)

        assertNull(android.crash)
        assertFalse(android.running)
    }

    @Test
    fun aRefusedFirstStartIsReportedButARefusedRepeatIsNot() {
        val android = FakeAndroid(refuseStarts = true)
        val commands = PhoneRuntimeServiceCommands(android)

        assertFalse(commands.runtimeStateChanged(running = true))
        assertTrue(commands.runtimeStateChanged(running = false))
        assertFalse(android.running)

        android.refuseStarts = false
        assertTrue(commands.runtimeStateChanged(running = true))
        android.deliver({ true })
        // Ready after Starting asks again; Android may refuse that in the background, but the service is up.
        android.refuseStarts = true
        assertTrue(commands.runtimeStateChanged(running = true))
        assertTrue(android.foreground)
    }

    @Test
    fun commandForEachStartIntent() {
        val stopRuntime = PhoneRuntimeServiceCommands.ACTION_STOP_RUNTIME
        val stopService = PhoneRuntimeServiceCommands.ACTION_STOP_SERVICE
        assertEquals(PhoneRuntimeServiceCommand.KEEP_RUNNING, PhoneRuntimeServiceCommands.command(null, true))
        assertEquals(PhoneRuntimeServiceCommand.STOP_SERVICE, PhoneRuntimeServiceCommands.command(null, false))
        assertEquals(PhoneRuntimeServiceCommand.STOP_RUNTIME, PhoneRuntimeServiceCommands.command(stopRuntime, true))
        assertEquals(PhoneRuntimeServiceCommand.STOP_SERVICE, PhoneRuntimeServiceCommands.command(stopRuntime, false))
        assertEquals(PhoneRuntimeServiceCommand.STOP_SERVICE, PhoneRuntimeServiceCommands.command(stopService, true))
    }
}
