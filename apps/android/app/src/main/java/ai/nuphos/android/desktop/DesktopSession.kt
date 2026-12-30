package ai.nuphos.android.desktop

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.AccountApi
import android.view.KeyEvent
import androidx.compose.runtime.*
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.RequestBody.Companion.toRequestBody
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString
import java.io.IOException
import java.net.URLDecoder

internal data class BrowserTabTarget(val id: String, val viewport: IntSize)

/** Each connection starts watching. Its captured identity must remain valid for every operation. */
internal class DesktopSession(
    private val token: String, private val team: String, private val conversation: String,
    private val scope: CoroutineScope, private val current: () -> Boolean,
    private val calls: OkHttpClient = Http.client,
    private val endpoint: String = NuphosApi.baseUrl(token),
    private val timing: DesktopTiming = DesktopTiming(),
    private val runtimeTarget: Boolean = false,
    private val existingDisplay: Int? = null,
    private val browserTab: BrowserTabTarget? = null,
    /** The computer that display is on, when a `computer` question hands over another computer than the conversation's own. */
    private val device: String? = null,
    /** The WebRTC viewer, null for the WebSocket only. */
    private val rtcViewer: ((String, DesktopRtc.Events) -> DesktopRtc)? = DesktopRtc::native,
    /** What a computer that cannot be reached is told, in the app's language. */
    private val unreachable: String,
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
    /** The viewer that shows the desktop, once its picture does; input goes on its channels. */
    @Volatile private var rtc: DesktopRtc? = null
    /** Set when WebRTC went away after it showed the desktop: the reconnection does without it. */
    @Volatile private var noRtc = false
    /** Set when a connection ended while the person held control, without them stopping it: the next one takes it back. */
    @Volatile private var resumeControl = false
    /** A picture was shown on this connection, or on an earlier one since the session started. */
    @Volatile private var shown = false
    @Volatile private var wasLive = false
    private fun showing() {
        shown = true; wasLive = true; phase = Phase.Live
        if (resumeControl) { resumeControl = false; control(true) }
    }
    private var lastButtons = 0
    private data class Keystroke(val code: Int, val modifiers: Set<Int>)
    private val pendingText = ArrayDeque<Keystroke>()
    private var textJob: Job? = null
    private val heldKeys = mutableMapOf<Int, Int>()
    var latchedModifiers by mutableStateOf(emptySet<Int>())
        private set
    private val physicalKeys = mutableMapOf<Pair<Int, Int>, Keystroke>()
    private var pointerButtons = 0
    private var pointerModifiers = emptySet<Int>()
    private var pointerX=0; private var pointerY=0
    private fun active(g: Int)=g==generation && current()
    fun start() {
        if(job!=null || !current()) return
        val owner=++generation
        job=scope.launch {
            var failures=0
            while(active(owner)) {
                phase=Phase.Connecting; canFitWindow=false; showsWindow=true; controlling=false; error=null; shown=false
                val withRtc=!noRtc
                try { connect(owner) }
                catch(e: CancellationException) { throw e }
                catch(e: Exception) { if(!active(owner)) break; /* The app ended it, WebRTC being lost: not a failure to wait on, the picture is frozen until the WebSocket is back. */ if(withRtc && noRtc) continue; /* A refusal ends a desktop that never showed; one that was live counts it against its retries, its computer may be coming back (a 404 meanwhile). */ if(e is IllegalArgumentException && !wasLive) { error=e.message ?: "Unsupported desktop stream."; phase=Phase.Failed; break }; failures++; /* A desktop that never showed a picture fails on its first failure; one that was live keeps its retries. Only the computer's own reason takes the place of the offline message. */ if(!wasLive || failures>=timing.maxFailures) { error=(e as? DesktopRefused)?.message ?: unreachable; phase=Phase.Failed; break } }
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
            for(key in heldKeys.keys) socket?.send(RfbProtocol.key(key,false).toByteString().base64())
            socket?.send(RfbProtocol.pointer(0,pointerX,pointerY).toByteString().base64())
            socket?.send("{\"t\":\"control\",\"owner\":\"agent\"}")
        }
        generation++; resumeControl=false; cancelText(); controlling=false; resetInput(); job?.cancel(); job=null
        opening?.cancel(); opening=null; if(hadControl) socket?.close(1000,null) else socket?.cancel(); socket=null; protocol=null
        picture=null; cursor=null; width=0; height=0; shown=false; wasLive=false; phase=Phase.Closed
    }
    fun control(human: Boolean) {
        if(phase!=Phase.Live || !current()) { stop(); return }
        if(!human) { cancelText(); for(key in heldKeys.keys) input(RfbProtocol.key(key,false)); resetInput(); input(RfbProtocol.pointer(0,pointerX,pointerY)) }
        if(socket?.send("{\"t\":\"control\",\"owner\":\"${if(human) "human" else "agent"}\"}")==true) controlling=human
        else stop()
    }
    private fun input(bytes: ByteArray) {
        if(!current() || phase!=Phase.Live || !controlling) return
        val viewer=rtc
        if(viewer!=null && (bytes[0]==5.toByte() || bytes[0]==4.toByte())) {
            val pointer=bytes[0]==5.toByte()
            // Only a move with no button held, before or now, may be dropped: the next one says where the pointer is.
            val lossy=pointer && (bytes[1].toInt() or lastButtons)==0
            if(pointer) lastButtons=bytes[1].toInt() and 255
            if(viewer.send(rtcInput(bytes),lossy)) return
        }
        socket?.send(bytes.toByteString().base64())
    }
    fun pointer(x: Float, y: Float, buttons: Int) {
        if (width <= 0 || height <= 0) return
        pointerLocation = androidx.compose.ui.geometry.Offset(x, y)
        pointerX = x.toInt().coerceIn(0, width - 1)
        pointerY = y.toInt().coerceIn(0, height - 1)
        if (!acceptsInput()) return
        val pressed = buttons and 7
        if (pointerButtons == 0 && pressed != 0) {
            pointerModifiers = takeLatch()
            pointerModifiers.forEach(::press)
        }
        input(RfbProtocol.pointer(buttons, pointerX, pointerY))
        if (pointerButtons != 0 && pressed == 0) {
            pointerModifiers.reversed().forEach(::release)
            pointerModifiers = emptySet()
        }
        pointerButtons = pressed
    }
    var canFitWindow by mutableStateOf(false); private set
    var showsWindow by mutableStateOf(true); private set
    fun toggleWindow() { if (controlling && canFitWindow) showsWindow = !showsWindow }
    fun fit(width: Int, height: Int) {
        if (canFitWindow && width in 64..65535 && height in 64..65535)
            input(RfbProtocol.setDesktopSize(width, height, showsWindow))
    }
    private fun acceptsInput() = controlling && current() && phase == Phase.Live

    fun toggleLatch(code: Int) {
        if (!acceptsInput()) return
        latchedModifiers = if (code in latchedModifiers) latchedModifiers - code else latchedModifiers + code
    }

    private fun takeLatch(): Set<Int> = latchedModifiers.also { latchedModifiers = emptySet() }

    // A key, pointer gesture, and hardware shortcut can share a modifier.
    private fun press(code: Int) {
        val count = heldKeys[code] ?: 0
        heldKeys[code] = count + 1
        if (count == 0) input(RfbProtocol.key(code, true))
    }

    private fun release(code: Int) {
        val count = heldKeys[code] ?: return
        if (count > 1) {
            heldKeys[code] = count - 1
        } else {
            heldKeys.remove(code)
            input(RfbProtocol.key(code, false))
        }
    }

    fun key(code: Int) {
        if (!acceptsInput()) return
        tapKey(code, takeLatch())
    }

    private fun tapKey(code: Int, modifiers: Set<Int>) {
        modifiers.forEach(::press)
        press(code)
        release(code)
        modifiers.reversed().forEach(::release)
    }

    fun physicalKey(event: KeyEvent, textFieldOpen: Boolean, composing: Boolean): Boolean {
        if (!acceptsInput() || event.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0) return false
        val id = event.deviceId to event.keyCode
        if (event.action == KeyEvent.ACTION_UP) {
            val previous = physicalKeys.remove(id) ?: return false
            release(previous.code)
            previous.modifiers.reversed().forEach(::release)
            return true
        }
        if (event.action != KeyEvent.ACTION_DOWN) return false
        val previous = physicalKeys[id]
        if (previous != null) {
            input(RfbProtocol.key(previous.code, true))
            return true
        }
        if (event.repeatCount > 0) return false
        val shortcut = event.isCtrlPressed || event.isAltPressed || event.isMetaPressed
        if (composing && !shortcut) return false
        val code = event.desktopKeysym(allowText = !textFieldOpen || shortcut) ?: return false
        val modifiers = takeLatch() + event.desktopModifiers(includeShift = shortcut || event.desktopSpecialKeysym() != null)
        physicalKeys[id] = Keystroke(code, modifiers)
        modifiers.forEach(::press)
        press(code)
        return true
    }

    fun releasePhysicalKeys() {
        physicalKeys.values.forEach { release(it.code) }
        physicalKeys.values.forEach { it.modifiers.reversed().forEach(::release) }
        physicalKeys.clear()
    }

    private fun resetInput() {
        heldKeys.clear()
        physicalKeys.clear()
        latchedModifiers = emptySet()
        pointerButtons = 0
        pointerModifiers = emptySet()
    }

    private fun cancelText() {
        textJob?.cancel()
        textJob = null
        pendingText.clear()
    }

    fun type(text: String): Boolean {
        if (!controlling || !current() || phase != Phase.Live || text.isEmpty()) return false
        if (text.length > 4096 - pendingText.size) return false
        var modifiers = takeLatch()
        text.codePoints().forEach { code ->
            pendingText.addLast(Keystroke(if (code == 10) 0xff0d else unicodeKeysym(code), modifiers))
            modifiers = emptySet()
        }
        if (textJob?.isActive != true) {
            textJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
                while (pendingText.isNotEmpty() && controlling && current()) {
                    val stroke = pendingText.removeFirst()
                    tapKey(stroke.code, stroke.modifiers)
                    delay(40)
                }
            }
        }
        return true
    }
    fun keyframe() { rtc?.keyframe() ?: protocol?.request(false) }
    /** The decoded picture's size: over WebRTC nothing else tells it, and input is in its pixels. */
    fun resized(w: Int, h: Int) { if(rtc!=null && w>0 && h>0) { width=w; height=h } }
    private suspend fun connect(owner: Int) {
        val base=endpoint.toHttpUrl().newBuilder().addPathSegment("teams").addPathSegment(team)
            .addPathSegment("runtime-desktop").apply { if (runtimeTarget) addPathSegment("runtime") }
            .addPathSegment(conversation).build()
        val opened = if (browserTab != null) -1 else existingDisplay?.also { require(it in 0..65535) } ?: withContext(Dispatchers.IO) {
            val call=calls.newCall(authorize(Request.Builder().url(base).post("{}".toRequestBody(Http.jsonMedia))).build())
            opening=call
            if(!active(owner)) { call.cancel(); throw CancellationException() }
            try { call.execute().use { response ->
                if(response.code==409) statedReason(response)?.let { throw DesktopRefused(it) }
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
        val viewer=java.util.concurrent.atomic.AtomicReference<DesktopRtc?>()
        val live=java.util.concurrent.atomic.AtomicBoolean()
        val bufferedBytes=java.util.concurrent.atomic.AtomicInteger()
        val url = if (browserTab == null) base.newBuilder().addPathSegment(opened.toString())
            // Display numbers are per computer, so another computer's is named.
            .apply { if (device != null) addQueryParameter("device", device) }
            // The desktop's bytes come as binary messages; an older backend ignores this and sends base64 text.
            .addQueryParameter("binary", "1").build()
        else endpoint.toHttpUrl().newBuilder().addPathSegment("teams").addPathSegment(team)
            .addPathSegment("browser-tabs").addPathSegment(conversation).addPathSegment(browserTab.id)
            .addPathSegment("view")
            .addQueryParameter("w", browserTab.viewport.width.toString())
            .addQueryParameter("h", browserTab.viewport.height.toString())
            .addQueryParameter("binary", "1").build()
        fun signaled(webSocket: WebSocket,text: String) {
            val message=runCatching { Json.parseToJsonElement(text).jsonObject["rtc"]?.jsonObject }.getOrNull() ?: return
            if(message["kind"]?.jsonPrimitive?.contentOrNull!="config") { runCatching { viewer.get()?.signal(message.toString()) }; return }
            val make=rtcViewer ?: return
            if(viewer.get()!=null) return
            val opened=java.util.concurrent.atomic.AtomicBoolean()
            // The next picture shown must be a keyframe that starts the decoder again: the first, and after it failed.
            val fresh=java.util.concurrent.atomic.AtomicBoolean(true)
            val events=object : DesktopRtc.Events {
                override fun signal(json: String) { if(active(owner)) webSocket.send("{\"rtc\":$json}") }
                override fun open() { opened.set(true); viewer.get()?.keyframe() }
                override fun frame(unit: ByteArray,key: Boolean) {
                    val made=viewer.get() ?: return
                    if(!active(owner) || !opened.get() || fresh.get() && !key) return
                    if(!live.getAndSet(true)) { rtc=made; picture=null }
                    try { onVideo?.invoke(width,height,unit,if(fresh.getAndSet(false))1 else 0) }
                    catch(e: Exception) { fresh.set(true); made.keyframe(); return }
                    showing()
                }
                override fun lost() {
                    // As Nuphos Desktop does: once it showed the desktop, the next connection is the WebSocket alone.
                    if(active(owner) && live.get()) { noRtc=true; webSocket.cancel() }
                }
            }
            // Without the native library, or with servers it cannot use, the WebSocket keeps the desktop.
            viewer.set(runCatching { make(message["iceServers"]?.toString() ?: "[]",events) }.getOrNull())
        }
        val ws=calls.newBuilder().pingInterval(15,java.util.concurrent.TimeUnit.SECONDS).build().newWebSocket(authorize(Request.Builder().url(url)).build(),object: WebSocketListener() {
            override fun onMessage(webSocket: WebSocket,text: String) {
                if(text.startsWith("{") && text.length<=65536) { if(active(owner)) signaled(webSocket,text); return }
                if(!active(owner) || text.length>RfbProtocol.MAX_BYTES*4/3+4) { webSocket.cancel(); chunks.close(IOException("Invalid desktop frame")); return }
                received(webSocket,text.decodeBase64())
            }
            override fun onMessage(webSocket: WebSocket,bytes: okio.ByteString) {
                if(!active(owner)) { webSocket.cancel(); chunks.close(IOException("Invalid desktop frame")); return }
                received(webSocket,bytes)
            }
            private fun received(webSocket: WebSocket,frame: okio.ByteString?) {
                // The picture comes over WebRTC: the stream stops once its updates are no longer asked for.
                if(live.get() || frame!=null && frame.size==0) return
                if(frame==null || frame.size>RfbProtocol.MAX_BYTES || bufferedBytes.addAndGet(frame.size)>RfbProtocol.MAX_BYTES*2 || chunks.trySend(frame.toByteArray()).isFailure) { webSocket.cancel(); chunks.close(IOException("Desktop stream cannot keep up")) }
            }
            override fun onClosing(webSocket: WebSocket,code: Int,reason: String) { webSocket.close(code,null); chunks.close() }
            override fun onFailure(webSocket: WebSocket,t: Throwable,response: Response?) { chunks.close(socketRefusal(response)?.let(::DesktopRefused) ?: IOException("Desktop connection ended")) }
            override fun onClosed(webSocket: WebSocket,code: Int,reason: String) { chunks.close() }
        })
        if(!active(owner)) { ws.cancel(); throw CancellationException() }; socket=ws
        // Asked for as Nuphos Desktop does; a backend or computer without WebRTC answers unsupported or not at all.
        if(browserTab==null && !noRtc && rtcViewer!=null) ws.send("{\"rtc\":{\"kind\":\"hello\"}}")
        val rfbReady=java.util.concurrent.atomic.AtomicBoolean(); val receivedPicture=java.util.concurrent.atomic.AtomicBoolean(); val idle=java.util.concurrent.atomic.AtomicBoolean()
        val handshakeDeadline=desktopNow()+timing.handshakeMillis
        // A computer that is off, or whose host is gone, can accept the stream and then say nothing.
        val firstPictureDeadline=desktopNow()+timing.firstPictureMillis
        val pictureDeadline=java.util.concurrent.atomic.AtomicLong(Long.MAX_VALUE)
        val connectionProtocol=java.util.concurrent.atomic.AtomicReference<RfbProtocol?>()
        val refresh=scope.launch {
            while(active(owner)) {
                delay(timing.refreshMillis)
                if(rfbReady.get() && !live.get()) { pictureDeadline.set(desktopNow()+timing.frameMillis); receivedPicture.set(false); connectionProtocol.get()?.request(false) }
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
                            val byStage=if(live.get())Long.MAX_VALUE else if(!rfbReady.get())handshakeDeadline else if(!receivedPicture.get()) { if(idle.get())pictureDeadline.get() else minOf(pictureDeadline.get(),progressDeadline) } else if(idle.get())Long.MAX_VALUE else progressDeadline
                            val deadline=if(shown)byStage else minOf(byStage,firstPictureDeadline)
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
                    frame={ w,h,pixels -> if(active(owner) && !live.get()) { receivedPicture.set(true); width=w; height=h; picture=pixels; showing() } },
                    video={ w,h,bytes,flags -> if(active(owner) && !live.get()) { receivedPicture.set(true); picture=null; onVideo?.invoke(w,h,bytes,flags); showing() } },
                    serverName={ if(active(owner)) canFitWindow = it == "Nuphos Mac" },
                    waiting={ idle.set(it) },
                    cursor={ w,h,hx,hy,pixels -> if(active(owner)) cursor=if(w>0 && h>0) Cursor(w,h,hx,hy,pixels) else null },
                    pointerPosition={ x,y -> if(active(owner)) pointerLocation=androidx.compose.ui.geometry.Offset(x.toFloat(),y.toFloat()) })
                protocol=rfb; connectionProtocol.set(rfb)
                rfb.use { it.run() }
            }
        } finally {
            refresh.cancel(); viewer.getAndSet(null)?.let { if(rtc===it) rtc=null; it.close() }; if(active(owner)) ws.cancel() else ws.close(1000,null); chunks.cancel()
            if(active(owner)) { if(controlling) resumeControl=true; cancelText(); socket=null; protocol=null; controlling=false; resetInput(); phase=Phase.Connecting }
        }
    }
    private fun ensureCurrent(owner: Int) { if(!active(owner)) throw CancellationException() }
    private fun authorize(builder: Request.Builder)=builder.header("Authorization","Bearer $token")
        .header("x-nuphos-ai-consent-version",AccountApi.AI_CONSENT_VERSION).header("x-atlas-client",Http.clientHeader())
}

/** An RFB pointer or key event as the computer's data channels take it, as Nuphos Desktop sends it. */
internal fun rtcInput(bytes: ByteArray): String {
    val at=java.nio.ByteBuffer.wrap(bytes)
    return if(bytes[0]==5.toByte()) "{\"k\":\"p\",\"x\":${at.getShort(2).toInt() and 0xffff},\"y\":${at.getShort(4).toInt() and 0xffff},\"b\":${bytes[1].toInt() and 255}}"
    else "{\"k\":\"k\",\"d\":${bytes[1]!=0.toByte()},\"s\":${at.getInt(4).toLong() and 0xffffffffL}}"
}

internal data class DesktopTiming(val handshakeMillis: Long=10_000,val frameMillis: Long=20_000,val progressMillis: Long=10_000,val refreshMillis: Long=30_000,val maxFailures: Int=6,val firstPictureMillis: Long=8_000)
private class DesktopStalled : IOException()
/** The computer answered that it cannot show its desktop, and why. */
private class DesktopRefused(reason: String) : IOException(reason)
private fun desktopNow()=System.nanoTime()/1_000_000

/** The backend's own reason, such as a Mac that has not allowed Accessibility for Nuphos. */
internal fun desktopRefusal(response: Response): String=statedReason(response) ?: "Desktop is not available to this account."
private fun statedReason(response: Response): String?=
    runCatching { Json.parseToJsonElement(response.peekBody(4096).string()).jsonObject["error"]?.jsonObject?.get("message")?.jsonPrimitive?.contentOrNull }.getOrNull()
        ?.takeIf { it.isNotBlank() }

/** The same reason on a refused WebSocket, where the backend gives it percent-encoded in a header. */
private fun socketRefusal(response: Response?): String?=response?.takeIf { it.code==409 }?.header("x-nuphos-refusal")
    ?.let { runCatching { URLDecoder.decode(it,"UTF-8") }.getOrNull() }?.takeIf { it.isNotBlank() }
