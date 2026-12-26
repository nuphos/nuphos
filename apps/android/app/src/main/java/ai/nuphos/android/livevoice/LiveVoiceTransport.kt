package ai.nuphos.android.livevoice

import ai.nuphos.android.data.Http
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/** One live WebSocket connection to Gemini Live. */
interface LiveVoiceSocket {
    fun send(text: String)
    fun close()
}

/** What a connection reports; calls may come from any thread. */
interface LiveVoiceSocketListener {
    fun onOpen()
    fun onMessage(text: String)
    /** Once, when the connection ended or failed; never after [LiveVoiceSocket.close]. */
    fun onClosed(failure: Throwable?)
}

interface LiveVoiceTransport {
    fun open(url: HttpUrl, listener: LiveVoiceSocketListener): LiveVoiceSocket
}

/** OkHttp's WebSocket on the app's own client; the token travels in the URL, so no account header is sent. */
class OkHttpLiveVoiceTransport(
    private val client: OkHttpClient = Http.client.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS)
        .callTimeout(0, TimeUnit.MILLISECONDS).pingInterval(20, TimeUnit.SECONDS).build(),
) : LiveVoiceTransport {
    override fun open(url: HttpUrl, listener: LiveVoiceSocketListener): LiveVoiceSocket {
        val closed = java.util.concurrent.atomic.AtomicBoolean(false)
        fun finish(failure: Throwable?) { if (closed.compareAndSet(false, true)) listener.onClosed(failure) }
        val socket = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { if (!closed.get()) listener.onOpen() }
            override fun onMessage(webSocket: WebSocket, text: String) { if (!closed.get()) listener.onMessage(text) }
            // Gemini sends its JSON frames as binary.
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) { if (!closed.get()) listener.onMessage(bytes.utf8()) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                android.util.Log.w(TAG, "socket closing: code $code")
                webSocket.close(1000, null)
                finish(null)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = finish(null)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = finish(t)
        })
        return object : LiveVoiceSocket {
            override fun send(text: String) { if (!closed.get()) socket.send(text) }
            override fun close() {
                if (closed.compareAndSet(false, true)) socket.close(1000, null)
            }
        }
    }

    private companion object { const val TAG = "LiveVoice" }
}
