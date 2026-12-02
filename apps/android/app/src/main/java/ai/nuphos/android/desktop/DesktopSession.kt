package ai.nuphos.android.desktop

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.AccountApi
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.RequestBody.Companion.toRequestBody
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString
import java.io.IOException

/** Each connection starts watching. Its captured identity must remain valid for every operation. */
internal class DesktopSession(
    private val token: String, private val team: String, private val conversation: String,
    private val scope: CoroutineScope, private val current: () -> Boolean,
    private val calls: OkHttpClient = Http.client,
    private val endpoint: String = NuphosApi.baseUrl(token),
    private val timing: DesktopTiming = DesktopTiming(),
    private val runtimeTarget: Boolean = false,
    private val existingDisplay: Int? = null,
    private val browserTab: String? = null,
    /** The computer that display is on, when a `computer` question hands over another computer than the conversation's own. */
    private val device: String? = null,
) {
    enum class Phase { Connecting, Live, Failed, Closed }
    var phase by mutableStateOf(Phase.Closed); private set
    var controlling by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var width by mutableIntStateOf(0); private set
    var height by mutableIntStateOf(0); private set
    var picture by mutableStateOf<IntArray?>(null); private set
    var display by mutableIntStateOf(-1); private set
    data class Cursor(val width: Int,val height: Int,val hotX: Int,val hotY: Int,val pixels: IntArray)
    var cursor by mutableStateOf<Cursor?>(null); private set
    var pointerLocation by mutableStateOf(androidx.compose.ui.geometry.Offset.Zero); private set
    var onVideo: ((Int,Int,ByteArray,Int) -> Unit)? = null
    private var job: Job? = null
    private var socket: WebSocket? = null
    private var opening: Call? = null
    private var protocol: RfbProtocol? = null
    private var generation=0
    private val pendingText = ArrayDeque<Int>()
    private var textJob: Job? = null
    private val heldKeys=mutableSetOf<Int>()
    private var pointerX=0; private var pointerY=0
    private fun active(g: Int)=g==generation && current()
    fun start() {
        if(job!=null || !current()) return
        val owner=++generation
        job=scope.launch {
            var failures=0
            while(active(owner)) {
                phase=Phase.Connecting; canFitWindow=false; showsWindow=true; controlling=false; error=null
                try { connect(owner) }
                catch(e: CancellationException) { throw e }
                catch(e: Exception) { if(!active(owner)) break; if(e is IllegalArgumentException) { error=e.message ?: "Unsupported desktop stream."; phase=Phase.Failed; break }; failures++; if(failures>=timing.maxFailures) { error=if(e is DesktopStalled) "The desktop stopped responding. Retry to reconnect." else "Could not connect to this desktop. Check the computer and try again."; phase=Phase.Failed; break } }
                if(active(owner)) delay(minOf(15_000L,1000L shl minOf(failures,4)))
            }
        }
    }
    fun retry() { stop(); start() }
    fun fail(message: String) { stop(); error=message; phase=Phase.Failed }
    fun stop() {
        // Release held inputs while this connection still owns control, then close even if identity was revoked.
        val hadControl=controlling
        if(controlling) {
            for(key in heldKeys) socket?.send(RfbProtocol.key(key,false).toByteString().base64())
            socket?.send(RfbProtocol.pointer(0,pointerX,pointerY).toByteString().base64())
            socket?.send("{\"t\":\"control\",\"owner\":\"agent\"}")
        }
        generation++; cancelText(); controlling=false; heldKeys.clear(); job?.cancel(); job=null
        opening?.cancel(); opening=null; if(hadControl) socket?.close(1000,null) else socket?.cancel(); socket=null; protocol=null
        picture=null; cursor=null; width=0; height=0; phase=Phase.Closed
    }
    fun control(human: Boolean) {
        if(phase!=Phase.Live || !current()) { stop(); return }
        if(!human) { cancelText(); for(key in heldKeys) input(RfbProtocol.key(key,false)); heldKeys.clear(); input(RfbProtocol.pointer(0,pointerX,pointerY)) }
        if(socket?.send("{\"t\":\"control\",\"owner\":\"${if(human) "human" else "agent"}\"}")==true) controlling=human
        else stop()
    }
    private fun input(bytes: ByteArray) {
        if(current() && phase==Phase.Live && controlling) socket?.send(bytes.toByteString().base64())
    }
    fun pointer(x: Float,y: Float,buttons: Int) { if(width>0 && height>0) { pointerLocation=androidx.compose.ui.geometry.Offset(x,y); pointerX=x.toInt().coerceIn(0,width-1); pointerY=y.toInt().coerceIn(0,height-1); input(RfbProtocol.pointer(buttons,pointerX,pointerY)) } }
    var canFitWindow by mutableStateOf(false); private set
    var showsWindow by mutableStateOf(true); private set
    fun toggleWindow() { if (controlling && canFitWindow) showsWindow = !showsWindow }
    fun fit(width: Int, height: Int) {
        if (canFitWindow && width in 64..65535 && height in 64..65535)
            input(RfbProtocol.setDesktopSize(width, height, showsWindow))
    }
    fun key(code: Int) { input(RfbProtocol.key(code,true)); input(RfbProtocol.key(code,false)) }
    fun modifier(code: Int,down: Boolean) { if(!controlling || !current()) return; if(down) heldKeys+=code else heldKeys-=code; input(RfbProtocol.key(code,down)) }
    private fun cancelText() {
        textJob?.cancel()
        textJob = null
        pendingText.clear()
    }

    fun type(text: String): Boolean {
        if (!controlling || !current() || phase != Phase.Live || text.isEmpty()) return false
        if (text.length > 4096 - pendingText.size) return false
        text.codePoints().forEach { pendingText.addLast(it) }
        if (textJob?.isActive != true) {
            textJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
                while (pendingText.isNotEmpty() && controlling && current()) {
                    val code = pendingText.removeFirst()
                    key(when (code) {
                        10 -> 0xff0d
                        in 32..255 -> code
                        else -> 0x01000000 or code
                    })
                    delay(40)
                }
            }
        }
        return true
    }
    fun keyframe() { protocol?.request(false) }
    private suspend fun connect(owner: Int) {
        val base=endpoint.toHttpUrl().newBuilder().addPathSegment("teams").addPathSegment(team)
            .addPathSegment("runtime-desktop").apply { if (runtimeTarget) addPathSegment("runtime") }
            .addPathSegment(conversation).build()
        val opened = if (browserTab != null) -1 else existingDisplay?.also { require(it in 0..65535) } ?: withContext(Dispatchers.IO) {
            val call=calls.newCall(authorize(Request.Builder().url(base).post("{}".toRequestBody(Http.jsonMedia))).build())
            opening=call
            if(!active(owner)) { call.cancel(); throw CancellationException() }
            try { call.execute().use { response ->
                require(response.isSuccessful) { desktopRefusal(response) }
                val body=response.body ?: throw IOException("No desktop response")
                require(body.contentLength()<=4096)
                val source=body.source(); require(!source.request(4097));
                Json.parseToJsonElement(source.readUtf8()).jsonObject["display"]?.jsonPrimitive?.intOrNull?.also { require(it in 0..65535) }
                    ?: throw IOException("Invalid desktop display")
            } } finally { if(opening===call) opening=null }
        }
        ensureCurrent(owner); display=opened
        val chunks=Channel<ByteArray>(64)
        val bufferedBytes=java.util.concurrent.atomic.AtomicInteger()
        val url = if (browserTab == null) base.newBuilder().addPathSegment(opened.toString())
            // Display numbers are per computer, so another computer's is named.
            .apply { if (device != null) addQueryParameter("device", device) }.build()
        else endpoint.toHttpUrl().newBuilder().addPathSegment("teams").addPathSegment(team)
            .addPathSegment("browser-tabs").addPathSegment(conversation).addPathSegment(browserTab)
            .addPathSegment("view").build()
        val ws=calls.newBuilder().pingInterval(15,java.util.concurrent.TimeUnit.SECONDS).build().newWebSocket(authorize(Request.Builder().url(url)).build(),object: WebSocketListener() {
            override fun onMessage(webSocket: WebSocket,text: String) {
                if(!active(owner) || text.length>RfbProtocol.MAX_BYTES*4/3+4) { webSocket.cancel(); chunks.close(IOException("Invalid desktop frame")); return }
                val bytes=text.decodeBase64()?.toByteArray()
                if(bytes!=null && bytes.isEmpty()) return
                if(bytes==null || bytes.size>RfbProtocol.MAX_BYTES || bufferedBytes.addAndGet(bytes.size)>RfbProtocol.MAX_BYTES*2 || chunks.trySend(bytes).isFailure) { webSocket.cancel(); chunks.close(IOException("Desktop stream cannot keep up")) }
            }
            override fun onClosing(webSocket: WebSocket,code: Int,reason: String) { webSocket.close(code,null); chunks.close() }
            override fun onMessage(webSocket: WebSocket,bytes: okio.ByteString) { webSocket.cancel(); chunks.close(IOException("Invalid desktop frame")) }
            override fun onFailure(webSocket: WebSocket,t: Throwable,response: Response?) { chunks.close(IOException("Desktop connection ended")) }
            override fun onClosed(webSocket: WebSocket,code: Int,reason: String) { chunks.close() }
        })
        if(!active(owner)) { ws.cancel(); throw CancellationException() }; socket=ws
        val rfbReady=java.util.concurrent.atomic.AtomicBoolean(); val receivedPicture=java.util.concurrent.atomic.AtomicBoolean(); val idle=java.util.concurrent.atomic.AtomicBoolean()
        val handshakeDeadline=desktopNow()+timing.handshakeMillis
        val pictureDeadline=java.util.concurrent.atomic.AtomicLong(Long.MAX_VALUE)
        val connectionProtocol=java.util.concurrent.atomic.AtomicReference<RfbProtocol?>()
        val refresh=scope.launch {
            while(active(owner)) {
                delay(timing.refreshMillis)
                if(rfbReady.get()) { pictureDeadline.set(desktopNow()+timing.frameMillis); receivedPicture.set(false); connectionProtocol.get()?.request(false) }
            }
        }
        try {
            withContext(Dispatchers.IO) {
                var buffered=ByteArray(0); var offset=0
                suspend fun read(count: Int): ByteArray {
                    require(count in 0..(RfbProtocol.MAX_PIXELS*4).toInt())
                    val result=ByteArray(count); var at=0; val progressDeadline=desktopNow()+timing.progressMillis
                    while(at<count) {
                        ensureCurrent(owner)
                        if(offset==buffered.size) {
                            val deadline=if(!rfbReady.get())handshakeDeadline else if(!receivedPicture.get()) { if(idle.get())pictureDeadline.get() else minOf(pictureDeadline.get(),progressDeadline) } else if(idle.get())Long.MAX_VALUE else progressDeadline
                            val remaining=deadline-desktopNow()
                            if(remaining<=0)throw DesktopStalled()
                            val next=withTimeoutOrNull(minOf(remaining,1000L)) { chunks.receive() } ?: continue
                            buffered=next; bufferedBytes.addAndGet(-buffered.size); offset=0
                        }
                        val n=minOf(count-at,buffered.size-offset); buffered.copyInto(result,at,offset,offset+n); at+=n; offset+=n
                    }
                    return result
                }
                val rfb=RfbProtocol(::read,{ bytes -> if(active(owner)) ws.send(bytes.toByteString().base64()) },
                    ready={ w,h -> if(active(owner)) { pictureDeadline.set(desktopNow()+timing.frameMillis); rfbReady.set(true); if (width != w || height != h) picture=null; width=w; height=h } },
                    frame={ w,h,pixels -> if(active(owner)) { receivedPicture.set(true); width=w; height=h; picture=pixels; phase=Phase.Live } },
                    video={ w,h,bytes,flags -> if(active(owner)) { receivedPicture.set(true); picture=null; onVideo?.invoke(w,h,bytes,flags); phase=Phase.Live } },
                    serverName={ if(active(owner)) canFitWindow = it == "Nuphos Mac" },
                    waiting={ idle.set(it) },
                    cursor={ w,h,hx,hy,pixels -> if(active(owner)) cursor=if(w>0 && h>0) Cursor(w,h,hx,hy,pixels) else null },
                    pointerPosition={ x,y -> if(active(owner)) pointerLocation=androidx.compose.ui.geometry.Offset(x.toFloat(),y.toFloat()) })
                protocol=rfb; connectionProtocol.set(rfb)
                rfb.use { it.run() }
            }
        } finally {
            refresh.cancel(); if(active(owner)) ws.cancel() else ws.close(1000,null); chunks.cancel()
            if(active(owner)) { cancelText(); socket=null; protocol=null; controlling=false; heldKeys.clear(); phase=Phase.Connecting }
        }
    }
    private fun ensureCurrent(owner: Int) { if(!active(owner)) throw CancellationException() }
    private fun authorize(builder: Request.Builder)=builder.header("Authorization","Bearer $token")
        .header("x-nuphos-ai-consent-version",AccountApi.AI_CONSENT_VERSION).header("x-atlas-client",Http.clientHeader())
}

internal data class DesktopTiming(val handshakeMillis: Long=10_000,val frameMillis: Long=20_000,val progressMillis: Long=10_000,val refreshMillis: Long=30_000,val maxFailures: Int=6)
private class DesktopStalled : IOException()
private fun desktopNow()=System.nanoTime()/1_000_000

/** The backend's own reason, such as a Mac that has not allowed Accessibility for Nuphos. */
internal fun desktopRefusal(response: Response): String=
    runCatching { Json.parseToJsonElement(response.peekBody(4096).string()).jsonObject["error"]?.jsonObject?.get("message")?.jsonPrimitive?.contentOrNull }.getOrNull()
        ?.takeIf { it.isNotBlank() } ?: "Desktop is not available to this account."
