package ai.nuphos.android.livevoice

import ai.nuphos.android.model.ChannelPost
import java.io.IOException
import java.time.Instant
import okhttp3.HttpUrl

/** A backend that hands out the grants a test queues, and records what the call asked of it. */
class FakeLiveVoiceApi(var start: () -> LiveVoiceGrant, var renew: () -> LiveVoiceGrant = { error("no renew queued") }) : LiveVoiceApiClient {
    var startedFor: String? = null
    var renews = 0
    val ended = mutableListOf<Pair<String, Map<String, Double>?>>()
    override suspend fun startCall(sessionId: String): LiveVoiceGrant { startedFor = sessionId; return start() }
    override suspend fun renewCall(callId: String): LiveVoiceGrant { renews += 1; return renew() }
    override suspend fun endCall(callId: String, usage: Map<String, Double>?) { ended += callId to usage }
}

class FakeLiveVoiceSocket(val url: HttpUrl, val listener: LiveVoiceSocketListener) : LiveVoiceSocket {
    val sent = mutableListOf<String>()
    var closed = false
    override fun send(text: String) { sent += text }
    override fun close() { closed = true }
    fun open() = listener.onOpen()
    fun receive(text: String) = listener.onMessage(text)
    fun drop() = listener.onClosed(IOException("dropped"))
}

class FakeLiveVoiceTransport : LiveVoiceTransport {
    val sockets = mutableListOf<FakeLiveVoiceSocket>()
    override fun open(url: HttpUrl, listener: LiveVoiceSocketListener) = FakeLiveVoiceSocket(url, listener).also { sockets += it }
}

class FakeLiveVoiceAudio(var failToStart: Boolean = false) : LiveVoiceAudioController {
    override var isMuted = false
    var started = false
    var stopped = false
    val played = mutableListOf<ByteArray>()
    var cleared = 0
    var onAudio: (ByteArray) -> Unit = {}
    var onPlaybackChange: (Boolean) -> Unit = {}
    var onInterrupted: () -> Unit = {}
    override fun start(onAudio: (ByteArray) -> Unit, onPlaybackChange: (Boolean) -> Unit, onInterrupted: () -> Unit) {
        if (failToStart) throw IOException("no microphone")
        started = true
        this.onAudio = onAudio; this.onPlaybackChange = onPlaybackChange; this.onInterrupted = onInterrupted
    }
    override fun enqueueOutput(pcm24kInt16: ByteArray) { played += pcm24kInt16 }
    override fun clearOutput() { cleared += 1 }
    override fun stop() { stopped = true }
}

class FakeLiveVoiceLink(override val botId: String = "bot-1") : LiveVoiceChannelLink {
    val posted = mutableListOf<Pair<String, String>>()
    var posts: List<ChannelPost> = emptyList()
    var questions: List<LiveVoiceOpenQuestion> = emptyList()
    var working = false
    var offline = false
    override suspend fun postMessage(id: String, text: String) { posted += id to text }
    override suspend fun readPosts() = posts
    override suspend fun readOpenQuestions() = questions
    override suspend fun isBotWorking() = working
    override suspend fun isBotOffline() = offline
}

fun grant(callId: String = "call-1", expiresAt: String = "2030-01-01T00:10:00Z") =
    LiveVoiceGrant(callId, "token", "wss://live.example.test/ws", "models/live", expiresAt)

fun botPost(id: String, text: String, sender: String = "bot-1", replyTo: String? = null, at: Long = 0) = ChannelPost(
    id = id, senderId = sender, isAgent = sender == "bot-1", name = "Bot", text = text, sentAt = Instant.ofEpochSecond(at),
    replyTo = replyTo?.let { ai.nuphos.android.model.ChannelReply(it, "", "") })

fun userPost(id: String, text: String) = botPost(id, text, sender = "user-1")
