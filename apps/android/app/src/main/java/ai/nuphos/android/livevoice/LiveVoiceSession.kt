package ai.nuphos.android.livevoice

import ai.nuphos.android.R
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.Words
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Why a call is over. */
sealed class LiveVoiceEnd {
    data object User : LiveVoiceEnd()
    data object Minutes : LiveVoiceEnd()
    data object Limit : LiveVoiceEnd()
    data object SubscriptionRequired : LiveVoiceEnd()
    data object MicrophoneDenied : LiveVoiceEnd()
    data object BotUnavailable : LiveVoiceEnd()
    data class Failed(val message: String) : LiveVoiceEnd()
}

enum class LiveVoicePhase { Connecting, Listening, Thinking, Speaking, Reconnecting, Ended }

/**
 * One live voice call in a 1:1 Bot chat: microphone permission, the backend's token lease, the Gemini Live
 * WebSocket, native audio and the `ask_nuphos` bridge to the chat. Everything runs on [scope]'s single thread;
 * the audio and socket callbacks, which arrive on other threads, hop onto it first. The call ends when the
 * screen leaves the foreground (the caller's job) and holds no foreground service.
 */
class LiveVoiceSession(
    val channelId: String,
    val botName: String,
    /** Post ids already visible when the call started; newer posts wait until the call ends. */
    val baselinePostIds: Set<String>,
    private val api: LiveVoiceApiClient,
    private val link: LiveVoiceChannelLink,
    private val transport: LiveVoiceTransport,
    private val audioFactory: (LiveVoiceGrant) -> LiveVoiceAudioController,
    private val requestMicPermission: suspend () -> Boolean,
    private val scope: CoroutineScope,
    private val now: () -> Instant = Instant::now,
) {
    var phase by mutableStateOf(LiveVoicePhase.Connecting)
        private set
    var endReason by mutableStateOf<LiveVoiceEnd?>(null)
        private set
    var isMuted by mutableStateOf(false)
        private set
    var startedAt by mutableStateOf<Instant?>(null)
        private set
    var activeRequestText by mutableStateOf<String?>(null)
        private set

    val isActive: Boolean get() = phase != LiveVoicePhase.Ended

    private var audio: LiveVoiceAudioController? = null
    private var bridge: ChannelAskNuphosBridge? = null
    private var socket: LiveVoiceSocket? = null
    private var socketGeneration = 0
    private var grant: LiveVoiceGrant? = null
    private var resumptionHandle: String? = null
    private var renewJob: Job? = null
    private var startJob: Job? = null

    private var socketLive = false
    private var isPlayingAudio = false
    private var pendingRequests = 0
    private var drops = 0
    private var renewing = false
    private var pendingEnd: LiveVoiceEnd? = null
    private var reportedEnd = false
    private val outbox = mutableListOf<String>()
    private val usageTotals = mutableMapOf<String, Double>()

    /** Starts the call; [precheckedSubscribed] false ends it before the microphone is asked for. */
    fun start(precheckedSubscribed: Boolean? = null) {
        if (startJob != null || !isActive) return
        startJob = scope.launch { runStart(precheckedSubscribed) }
    }

    fun toggleMute() {
        if (!isActive) return
        isMuted = !isMuted
        audio?.isMuted = isMuted
    }

    /** The chat changed (a new post or question): the bridge may be able to settle a request. */
    fun notifyChannelChanged() { bridge?.notifyChanged() }

    fun end(reason: LiveVoiceEnd = LiveVoiceEnd.User) {
        if (!isActive) return
        endReason = reason
        phase = LiveVoicePhase.Ended
        socketLive = false
        isPlayingAudio = false
        activeRequestText = null
        startJob?.cancel(); startJob = null
        renewJob?.cancel(); renewJob = null
        bridge?.close(); bridge = null
        val current = socket
        socket = null
        current?.close()
        audio?.stop(); audio = null
        endOnServerIfNeeded()
    }

    // Startup and connection

    private suspend fun runStart(precheckedSubscribed: Boolean?) {
        // Never prompt for the microphone when the team is known to need a subscription.
        if (precheckedSubscribed == false) { end(LiveVoiceEnd.SubscriptionRequired); return }

        val granted = requestMicPermission()
        if (!isActive) return
        if (!granted) { end(LiveVoiceEnd.MicrophoneDenied); return }

        val first = try {
            api.startCall(channelId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isActive) end(endReason(e))
            return
        }
        grant = first
        if (!isActive) { endOnServerIfNeeded(); return }

        bridge = ChannelAskNuphosBridge(
            scope = scope,
            link = link,
            onRespond = ::sendToolResponse,
            onPendingChange = { count, latest ->
                pendingRequests = count
                activeRequestText = if (count > 0) latest else null
                updateLivePhase()
            },
        )

        val controller = audioFactory(first)
        controller.isMuted = isMuted
        try {
            controller.start(
                onAudio = { pcm -> scope.launch { sendAudioChunk(pcm) } },
                onPlaybackChange = { playing ->
                    scope.launch {
                        if (!isActive) return@launch
                        isPlayingAudio = playing
                        updateLivePhase()
                    }
                },
                onInterrupted = { scope.launch { end(LiveVoiceEnd.Failed(Words(R.string.live_voice_route_interrupted))) } },
            )
        } catch (e: IOException) {
            end(LiveVoiceEnd.Failed(e.message ?: Words(R.string.live_voice_mic_failed)))
            return
        }
        audio = controller
        connect(first)
    }

    private fun connect(next: LiveVoiceGrant) {
        if (!isActive) return
        grant = next
        val url = LiveVoiceProtocol.socketUrl(next)
        if (url == null) { end(LiveVoiceEnd.Failed(Words(R.string.live_voice_connect_failed))); return }

        socketLive = false
        socketGeneration += 1
        val generation = socketGeneration
        socket = transport.open(url, object : LiveVoiceSocketListener {
            override fun onOpen() { scope.launch { opened(generation, next) } }
            override fun onMessage(text: String) { scope.launch { received(generation, text) } }
            override fun onClosed(failure: Throwable?) { scope.launch { closed(generation) } }
        })
        LiveVoiceProtocol.parseInstant(next.expiresAt)?.let { expires ->
            scheduleAt(expires.minusSeconds(LiveVoiceProtocol.RENEW_LEAD_SECONDS)) { renew() }
        }
    }

    private fun opened(generation: Int, next: LiveVoiceGrant) {
        if (!isActive || socketGeneration != generation) return
        socket?.send(LiveVoiceProtocol.setupMessage(next.model, resumptionHandle))
    }

    private fun received(generation: Int, text: String) {
        if (!isActive || socketGeneration != generation) return
        for (event in LiveVoiceProtocol.parseEvents(text)) {
            if (!isActive || socketGeneration != generation) return
            handle(event)
        }
    }

    private fun closed(generation: Int) {
        if (socketGeneration != generation) return
        socket = null
        socketLive = false
        if (!isActive) return
        drops += 1
        val pending = pendingEnd
        when {
            drops > MAX_DROPS -> end(LiveVoiceEnd.Failed(Words(R.string.live_voice_connection_lost)))
            pending != null -> end(pending)
            else -> { phase = LiveVoicePhase.Reconnecting; renew() }
        }
    }

    private fun handle(event: LiveVoiceEvent) {
        when (event) {
            LiveVoiceEvent.Ready -> {
                drops = 0
                socketLive = true
                if (startedAt == null) startedAt = now()
                updateLivePhase()
                if (outbox.isNotEmpty()) {
                    val queued = outbox.toList()
                    outbox.clear()
                    queued.forEach { socket?.send(it) }
                }
            }
            is LiveVoiceEvent.Audio -> audio?.enqueueOutput(event.pcm)
            LiveVoiceEvent.Interrupted -> audio?.clearOutput()
            is LiveVoiceEvent.ToolCall -> bridge?.ask(event.calls)
            is LiveVoiceEvent.ToolCancel -> bridge?.cancel(event.ids)
            is LiveVoiceEvent.Resumable -> resumptionHandle = event.handle
            LiveVoiceEvent.GoAway -> renew()
            is LiveVoiceEvent.Usage -> event.totals.forEach { (key, value) -> usageTotals[key] = (usageTotals[key] ?: 0.0) + value }
        }
    }

    private fun sendAudioChunk(pcm: ByteArray) {
        if (!isActive || !socketLive || isMuted) return
        socket?.send(LiveVoiceProtocol.audioMessage(pcm))
    }

    private fun sendToolResponse(response: LiveVoiceFunctionResponse) {
        if (!isActive) return
        val frame = LiveVoiceProtocol.toolResponseMessage(listOf(response))
        val live = socket
        if (socketLive && live != null) live.send(frame) else outbox += frame
    }

    private fun renew() {
        val current = grant ?: return
        if (!isActive || renewing || pendingEnd != null) return
        renewing = true
        scope.launch {
            val next = try {
                api.renewCall(current.callId)
            } catch (e: CancellationException) {
                renewing = false
                throw e
            } catch (e: Exception) {
                renewing = false
                if (isActive) runOut(endReason(e))
                return@launch
            }
            renewing = false
            if (!isActive) return@launch
            val nextAt = LiveVoiceProtocol.parseInstant(next.expiresAt)
            val currentAt = LiveVoiceProtocol.parseInstant(current.expiresAt)
            if (nextAt != null && currentAt != null && !nextAt.isAfter(currentAt)) { runOut(LiveVoiceEnd.Limit); return@launch }
            val old = socket
            socket = null
            socketLive = false
            old?.close()
            phase = LiveVoicePhase.Reconnecting
            connect(next)
        }
    }

    /** No more time can be granted: keep the current token open until it expires, then end cleanly. */
    private fun runOut(reason: LiveVoiceEnd) {
        pendingEnd = reason
        val expires = grant?.let { LiveVoiceProtocol.parseInstant(it.expiresAt) }
        if (socket != null && expires != null) scheduleAt(expires) { end(reason) } else end(reason)
    }

    private fun scheduleAt(at: Instant, action: () -> Unit) {
        renewJob?.cancel()
        val wait = Duration.between(now(), at).toMillis().coerceAtLeast(0)
        renewJob = scope.launch {
            if (wait > 0) delay(wait)
            action()
        }
    }

    private fun updateLivePhase() {
        if (!isActive || !socketLive) return
        phase = when {
            isPlayingAudio -> LiveVoicePhase.Speaking
            pendingRequests > 0 -> LiveVoicePhase.Thinking
            else -> LiveVoicePhase.Listening
        }
    }

    private fun endOnServerIfNeeded() {
        val callId = grant?.callId ?: return
        if (reportedEnd) return
        reportedEnd = true
        val usage = usageTotals.takeIf { it.isNotEmpty() }?.toMap()
        scope.launch { api.endCall(callId, usage) }
    }

    private fun endReason(error: Exception): LiveVoiceEnd {
        if (error is LiveVoiceApiError) return when {
            error.isSubscriptionRequired -> LiveVoiceEnd.SubscriptionRequired
            error.isMinutesExhausted -> LiveVoiceEnd.Minutes
            error.isCallTooLong -> LiveVoiceEnd.Limit
            error.isBotUnavailable -> LiveVoiceEnd.BotUnavailable
            else -> LiveVoiceEnd.Failed(error.message)
        }
        return LiveVoiceEnd.Failed(error.message ?: Words(R.string.live_voice_connect_failed))
    }

    companion object {
        private const val MAX_DROPS = 2

        /**
         * Separates pre-call history from the posts added during an active call. Call-period posts stay
         * hidden until the call ends; earlier pages before the baseline stay visible.
         */
        fun partitionPosts(posts: List<ChannelPost>, baselineIds: Set<String>, callActive: Boolean): Pair<List<ChannelPost>, Int> {
            if (!callActive) return posts to 0
            if (baselineIds.isEmpty()) return emptyList<ChannelPost>() to posts.size
            val last = posts.indexOfLast { it.id in baselineIds }
            if (last < 0) return emptyList<ChannelPost>() to posts.size
            val deferred = posts.size - (last + 1)
            if (deferred <= 0) return posts to 0
            return posts.subList(0, last + 1) to deferred
        }
    }
}
