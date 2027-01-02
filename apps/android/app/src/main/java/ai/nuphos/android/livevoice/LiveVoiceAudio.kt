package ai.nuphos.android.livevoice

import ai.nuphos.android.R
import ai.nuphos.android.model.Words
import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import java.io.IOException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** Native capture and playback for a call, behind an interface so tests need no hardware. */
interface LiveVoiceAudioController {
    var isMuted: Boolean
    /**
     * Starts capture and playback. [onAudio] gets 20 ms chunks of 16 kHz 16-bit mono PCM (any thread);
     * [onPlaybackChange] says whether the model's voice is playing (any thread); [onInterrupted]
     * says another app or the route took the audio away, so the call cannot go on (any thread).
     */
    @Throws(IOException::class)
    fun start(onAudio: (ByteArray) -> Unit, onPlaybackChange: (Boolean) -> Unit, onInterrupted: () -> Unit)
    fun enqueueOutput(pcm24kInt16: ByteArray)
    /** Drops what is queued or playing, so the person who spoke over the model is heard at once. */
    fun clearOutput()
    fun stop()
}

/**
 * The call's audio as a phone call has it: communication mode, `VOICE_COMMUNICATION` capture with the
 * device's echo canceller and noise suppressor, playback on the same audio session, and the speaker unless a
 * headset or Bluetooth device is connected. A headset connected during the call takes over, and when the device in
 * use goes away the call carries on with the next one, usually the speaker. It holds transient audio focus and gives
 * up the call when another app takes it, when no device can take over, or when the device stops the recording.
 */
class LiveVoiceAudioEngine(context: Context) : LiveVoiceAudioController {
    private val app = context.applicationContext
    private val manager = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())

    @Volatile override var isMuted = false
    @Volatile private var running = false
    private var record: AudioRecord? = null
    private var track: AudioTrack? = null
    private var echo: AcousticEchoCanceler? = null
    private var noise: NoiseSuppressor? = null
    private var captureThread: Thread? = null
    private var playbackThread: Thread? = null
    private var focus: AudioFocusRequest? = null
    private val route = LiveVoiceRoute(
        // Before Android 12 there is nothing to choose from; [speakerUnlessWired] routes the call instead.
        available = {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) manager.availableCommunicationDevices.map { LiveVoiceDevice(it.id, it.type) }
            else emptyList()
        },
        select = { id ->
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                manager.availableCommunicationDevices.firstOrNull { it.id == id }?.let(manager::setCommunicationDevice) ?: false
        },
        later = { retry -> main.postDelayed(retry, LiveVoiceRoute.RETRY_MS) },
        onGiveUp = { Log.w(TAG, "a connected headset did not become usable; the call stays on its device") },
    )
    private var onInterrupted: () -> Unit = {}
    private var onPlaybackChange: (Boolean) -> Unit = {}
    private val queue = LinkedBlockingQueue<ByteArray>()
    @Volatile private var flushes = 0

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) interrupted()
    }
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
            // A headset's microphone is reported as a device of its own, which a call cannot be moved to.
            speakerUnlessWired()
            route.afterConnection(added.filter { it.isSink }.mapTo(HashSet()) { LiveVoiceDevice(it.id, it.type) })
        }

        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
            speakerUnlessWired()
            if (!route.afterRemoval(removed.mapTo(HashSet()) { it.id })) interrupted()
        }
    }

    override fun start(onAudio: (ByteArray) -> Unit, onPlaybackChange: (Boolean) -> Unit, onInterrupted: () -> Unit) {
        if (running) return
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            throw IOException(Words(R.string.live_voice_mic_failed))
        }
        this.onPlaybackChange = onPlaybackChange
        this.onInterrupted = onInterrupted
        try {
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attributes).setOnAudioFocusChangeListener(focusListener, main).build()
            if (manager.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw IOException("focus")
            focus = request
            manager.mode = AudioManager.MODE_IN_COMMUNICATION
            route.choose()
            speakerUnlessWired()

            val input = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(LiveVoiceProtocol.INPUT_SAMPLE_RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
            val minInput = AudioRecord.getMinBufferSize(LiveVoiceProtocol.INPUT_SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minInput <= 0) throw IOException("input")
            val microphone = AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
                .setAudioFormat(input).setBufferSizeInBytes(maxOf(minInput, CHUNK_BYTES * 8)).build()
            record = microphone
            if (microphone.state != AudioRecord.STATE_INITIALIZED) throw IOException("input")
            // The platform's capture path already cancels echo; these make sure the effects are on where a device offers them.
            if (AcousticEchoCanceler.isAvailable()) echo = AcousticEchoCanceler.create(microphone.audioSessionId)?.also { it.enabled = true }
            if (NoiseSuppressor.isAvailable()) noise = NoiseSuppressor.create(microphone.audioSessionId)?.also { it.enabled = true }

            val output = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(LiveVoiceProtocol.OUTPUT_SAMPLE_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
            val minOutput = AudioTrack.getMinBufferSize(LiveVoiceProtocol.OUTPUT_SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minOutput <= 0) throw IOException("output")
            val speaker = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(output)
                .setTransferMode(AudioTrack.MODE_STREAM).setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                .setBufferSizeInBytes(maxOf(minOutput, OUTPUT_RATE_BYTES / 4))
                // The echo canceller listens to the track that shares the microphone's session.
                .setSessionId(microphone.audioSessionId).build()
            track = speaker

            manager.registerAudioDeviceCallback(devices, main)
            running = true
            microphone.startRecording()
            if (microphone.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw IOException("input")
            speaker.play()
            captureThread = Thread({ capture(microphone, onAudio) }, "live-voice-capture").also { it.start() }
            playbackThread = Thread({ play(speaker) }, "live-voice-playback").also { it.start() }
        } catch (e: Exception) {
            stop()
            throw IOException(Words(R.string.live_voice_mic_failed))
        }
    }

    private fun capture(microphone: AudioRecord, onAudio: (ByteArray) -> Unit) {
        val chunk = ByteArray(CHUNK_BYTES)
        var filled = 0
        while (running) {
            val read = microphone.read(chunk, filled, CHUNK_BYTES - filled)
            if (read < 0) { if (running) interrupted(); return }
            if (isMuted) { filled = 0; continue }
            filled += read
            if (filled == CHUNK_BYTES) { filled = 0; onAudio(chunk.copyOf()) }
        }
    }

    override fun enqueueOutput(pcm24kInt16: ByteArray) {
        if (running && pcm24kInt16.isNotEmpty()) queue.put(pcm24kInt16)
    }

    override fun clearOutput() {
        queue.clear()
        flushes++
    }

    /** The only thread that touches the track after start: a flush runs here, between two writes. */
    private fun play(speaker: AudioTrack) {
        var seenFlushes = 0
        var written = 0L
        var playing = false
        while (running) {
            if (seenFlushes != flushes) {
                seenFlushes = flushes
                queue.clear()
                speaker.pause(); speaker.flush(); speaker.play()
                written = 0
                if (playing) { playing = false; onPlaybackChange(false) }
            }
            val chunk = queue.poll(PLAYBACK_POLL_MS, TimeUnit.MILLISECONDS)
            if (chunk == null) {
                // Everything handed over has been heard: the model's voice is done.
                if (playing && speaker.playbackHeadPosition.toLong() >= written) { playing = false; onPlaybackChange(false) }
                continue
            }
            if (!playing) { playing = true; onPlaybackChange(true) }
            var offset = 0
            while (running && offset < chunk.size && seenFlushes == flushes) {
                val count = speaker.write(chunk, offset, chunk.size - offset, AudioTrack.WRITE_NON_BLOCKING)
                if (count < 0) { interrupted(); return }
                if (count == 0) { Thread.sleep(WRITE_RETRY_MS); continue }
                offset += count
                written += count / 2
            }
        }
        if (playing) onPlaybackChange(false)
    }

    private fun interrupted() { if (running) onInterrupted() }

    /** Android 10 and 11: the speaker unless a wired headset is plugged in. Bluetooth headsets are not used there. */
    @Suppress("DEPRECATION")
    private fun speakerUnlessWired() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return
        manager.isSpeakerphoneOn = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).none {
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
    }

    override fun stop() {
        running = false
        queue.clear()
        val threads = listOfNotNull(captureThread, playbackThread)
        captureThread = null
        playbackThread = null
        record?.let { runCatching { it.stop() } }
        track?.let { runCatching { it.pause(); it.flush() } }
        threads.forEach { if (it !== Thread.currentThread()) runCatching { it.join(JOIN_MS) } }
        echo?.release(); echo = null
        noise?.release(); noise = null
        record?.release(); record = null
        track?.release(); track = null
        runCatching { manager.unregisterAudioDeviceCallback(devices) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (route.release()) runCatching { manager.clearCommunicationDevice() }
        } else if (focus != null) {
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = false
        }
        focus?.let {
            manager.abandonAudioFocusRequest(it)
            // Withdraws this call's mode only, so another app's call keeps its own. `manager.mode` cannot say whether
            // to: it already reads normal once the call's audio is released, while the system is still in call mode.
            manager.mode = AudioManager.MODE_NORMAL
        }
        focus = null
    }

    private companion object {
        const val TAG = "LiveVoice"
        /** 20 ms of 16 kHz 16-bit mono. */
        const val CHUNK_BYTES = 640
        /** One second of 24 kHz 16-bit mono. */
        const val OUTPUT_RATE_BYTES = 48_000
        const val PLAYBACK_POLL_MS = 20L
        const val WRITE_RETRY_MS = 5L
        const val JOIN_MS = 300L
    }
}
