package ai.nuphos.android.livevoice

import android.media.AudioDeviceInfo

/** A device a call can use: `AudioDeviceInfo`'s id and type, which tests cannot build. */
internal data class LiveVoiceDevice(val id: Int, val type: Int)

/**
 * Which device a call uses: the headset or Bluetooth device that is connected, else the speaker, since a call in
 * communication mode would otherwise use the earpiece. [select] asks the system for a device by id, [later] runs a
 * block a moment later, and [onGiveUp] hears that a connected headset never became usable. Calls may come from any thread.
 */
internal class LiveVoiceRoute(
    private val available: () -> List<LiveVoiceDevice>,
    private val select: (Int) -> Boolean,
    private val later: (() -> Unit) -> Unit,
    private val onGiveUp: () -> Unit,
) {
    private var chosen: LiveVoiceDevice? = null
    /** Ids of the headsets connected last, while the call still has to move to one of them. */
    private var waiting: MutableSet<Int>? = null

    @Synchronized fun choose() {
        chosen = pick(available())?.also { select(it.id) }
    }

    /** Moves the call on when its own device is among [removed]; false when nothing can take over. */
    @Synchronized fun afterRemoval(removed: Set<Int>): Boolean {
        waiting?.removeAll(removed)
        if (chosen?.id !in removed) return true
        return moveTo(pick(available().filter { it.id !in removed }) ?: return false)
    }

    /**
     * Moves the call to a headset among [added], so the last one connected wins. The system can report a headset before
     * a call can use it, so this asks again for a short while; the call stays put when no try works.
     */
    @Synchronized fun afterConnection(added: Set<LiveVoiceDevice>) {
        val current = chosen ?: return
        val headsets = added.filter { it.type in HEADSETS }.mapTo(HashSet()) { it.id }
        // Registering for changes first reports every connected device, the headset in use among them.
        if (headsets.isEmpty() || current.id in headsets) return
        waiting = headsets
        moveToConnected(headsets, RETRIES)
    }

    /** Forgets the device; true when one was chosen. */
    @Synchronized fun release(): Boolean {
        waiting = null
        return (chosen != null).also { chosen = null }
    }

    /** Does nothing once [headsets] is no longer waited for: moved, removed, replaced by a newer one, or the call ended. */
    @Synchronized private fun moveToConnected(headsets: Set<Int>, retriesLeft: Int) {
        if (waiting !== headsets || headsets.isEmpty()) return
        if (headset(available().filter { it.id in headsets })?.let(::moveTo) == true) return
        if (retriesLeft > 0) return later { moveToConnected(headsets, retriesLeft - 1) }
        waiting = null
        onGiveUp()
    }

    private fun moveTo(next: LiveVoiceDevice): Boolean {
        // The system throws for a device that went away since it was listed.
        val moved = runCatching { select(next.id) }.getOrDefault(false)
        if (moved) {
            chosen = next
            if (waiting?.contains(next.id) == true) waiting = null
        }
        return moved
    }

    private fun headset(devices: List<LiveVoiceDevice>) = devices.firstOrNull { it.type in HEADSETS }

    private fun pick(devices: List<LiveVoiceDevice>) =
        headset(devices) ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }

    companion object {
        /** With [RETRY_MS] between tries, about two seconds. */
        const val RETRIES = 20
        const val RETRY_MS = 100L
        private val HEADSETS = setOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID,
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
        )
    }
}
