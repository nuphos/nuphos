package ai.nuphos.android.phone

/** How [PhoneRuntimeServiceCommands] reaches the service; the app passes the real Context calls. */
internal interface PhoneRuntimeServiceLauncher {
    /** `startForegroundService` with the plain or the stop intent. False when Android refused it. */
    fun startForeground(stop: Boolean): Boolean

    /** `stopService`, only safe once the service has called startForeground. */
    fun stopService()
}

/** What [PhoneRuntimeService] does with one start command. */
internal enum class PhoneRuntimeServiceCommand { KEEP_RUNNING, STOP_RUNTIME, STOP_SERVICE }

/**
 * Turns runtime state changes into service commands without Android types, so JVM tests cover the ordering.
 *
 * A service started with startForegroundService must reach startForeground before it is stopped, or Android
 * kills the app with ForegroundServiceDidNotStartInTimeException. A stop that follows a start too quickly can
 * win that race if it calls stopService, so a stop is another start command that the service handles itself:
 * it calls startForeground first, then stops.
 */
internal class PhoneRuntimeServiceCommands(private val launcher: PhoneRuntimeServiceLauncher) {
    private var started = false

    /** False when a running runtime has no foreground service because Android refused to start it. */
    fun runtimeStateChanged(running: Boolean): Boolean {
        if (running) {
            if (launcher.startForeground(stop = false)) started = true
            // A refused repeat start is fine while the service started earlier is still up.
            return started
        }
        // Nothing to stop, and a stop command would otherwise start the service just to stop it.
        if (!started) return true
        started = false
        // Refused only in background states where no start is pending, so stopping directly is safe there.
        if (!launcher.startForeground(stop = true)) launcher.stopService()
        return true
    }

    companion object {
        const val ACTION_STOP_SERVICE = "ai.nuphos.android.phone.STOP_SERVICE"
        const val ACTION_STOP_RUNTIME = "ai.nuphos.android.phone.STOP_RUNTIME"

        /** [action] is the start intent's action; [runtimeActive] is false when the runtime is stopped or gone. */
        fun command(action: String?, runtimeActive: Boolean): PhoneRuntimeServiceCommand = when {
            // The notification's Stop button: the runtime's stop reaches [runtimeStateChanged], which sends
            // ACTION_STOP_SERVICE, so the service keeps running until that command arrives.
            action == ACTION_STOP_RUNTIME && runtimeActive -> PhoneRuntimeServiceCommand.STOP_RUNTIME
            // Covers a stale start that arrives after the runtime stopped, and a process recreated without it.
            action == ACTION_STOP_SERVICE || !runtimeActive -> PhoneRuntimeServiceCommand.STOP_SERVICE
            else -> PhoneRuntimeServiceCommand.KEEP_RUNNING
        }
    }
}
