package ai.nuphos.android.desktop

import ai.nuphos.android.rtcview.Listener
import ai.nuphos.android.rtcview.Rtcview

/**
 * The desktop over WebRTC (#7696): the Go viewer in apps/android/rtcview, which answers the computer's
 * offer and hands over H.264 access units for [DesktopVideo]. Its signals go over the desktop's
 * WebSocket. Unit tests pass their own, so they never load the native library.
 */
internal interface DesktopRtc {
    /** What the viewer has for the session, on the viewer's own threads. */
    interface Events {
        /** A signal for the computer, the JSON that goes in {"rtc":…}. */
        fun signal(json: String)
        /** One access unit in Annex B; [key] starts a picture with its parameter sets. */
        fun frame(unit: ByteArray, key: Boolean)
        /** The input channel is open. */
        fun open()
        /** The connection ended without [close]. */
        fun lost()
    }
    /** A signal from the computer, the JSON inside its {"rtc":…}. */
    fun signal(json: String)
    /** An input event; [lossy] goes on the hover channel. False when no channel took it. */
    fun send(text: String, lossy: Boolean): Boolean
    fun keyframe()
    fun close()

    companion object {
        fun native(iceServers: String, events: Events): DesktopRtc {
            val viewer = Rtcview.newViewer(iceServers, object : Listener {
                override fun signal(json: String) = events.signal(json)
                override fun frame(unit: ByteArray, key: Boolean) = events.frame(unit, key)
                override fun open() = events.open()
                override fun lost() = events.lost()
            })
            return object : DesktopRtc {
                override fun signal(json: String) = viewer.signal(json)
                override fun send(text: String, lossy: Boolean) = viewer.send(text, lossy)
                override fun keyframe() = viewer.keyframe()
                override fun close() = viewer.close()
            }
        }
    }
}
