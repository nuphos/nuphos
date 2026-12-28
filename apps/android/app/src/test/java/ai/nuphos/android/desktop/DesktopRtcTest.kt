package ai.nuphos.android.desktop

import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Test

class DesktopRtcTest {
    private class FakeRtc(val iceServers: String, val events: DesktopRtc.Events) : DesktopRtc {
        val signals = LinkedBlockingQueue<String>()
        val sent = LinkedBlockingQueue<Pair<String, Boolean>>()
        val keyframes = AtomicInteger()
        @Volatile var closed = false
        override fun signal(json: String) { signals.put(json) }
        override fun send(text: String, lossy: Boolean) = sent.offer(text to lossy)
        override fun keyframe() { keyframes.incrementAndGet() }
        override fun close() { closed = true }
    }

    @Test fun theDesktopShowsOverWebRtcAndFallsBackToTheWebSocketWhenItIsLost() = runBlocking {
        RtcRelay().use { relay ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val viewers = LinkedBlockingQueue<FakeRtc>()
            val session = DesktopSession("synthetic", "team", "chat", scope, { true }, OkHttpClient(), relay.url,
                rtcViewer = { servers, events -> FakeRtc(servers, events).also(viewers::put) }, unreachable = "offline")
            val video = LinkedBlockingQueue<Pair<ByteArray, Int>>()
            var failDecoding = false
            session.onVideo = { _, _, bytes, flags -> if (failDecoding) { failDecoding = false; error("decoder") }; video.put(bytes to flags) }
            suspend fun <T> take(queue: BlockingQueue<T>): T = withContext(Dispatchers.IO) { requireNotNull(queue.poll(5, TimeUnit.SECONDS)) { "Nothing arrived within 5 s" } }
            suspend fun message(predicate: (String) -> Boolean): String {
                while (true) take(relay.messages).let { if (predicate(it)) return it }
            }
            try {
                session.start()
                assertEquals("{\"rtc\":{\"kind\":\"hello\"}}", message { it.startsWith("{") })
                relay.send("{\"rtc\":{\"kind\":\"config\",\"iceServers\":[{\"urls\":[\"stun:stun.example.test:3478\"]}]}}")
                val rtc = take(viewers)
                assertEquals("[{\"urls\":[\"stun:stun.example.test:3478\"]}]", rtc.iceServers)
                relay.send("{\"rtc\":{\"kind\":\"offer\",\"sdp\":\"v=0\"}}")
                assertEquals("{\"kind\":\"offer\",\"sdp\":\"v=0\"}", take(rtc.signals))
                rtc.events.signal("{\"kind\":\"answer\",\"sdp\":\"v=0\"}")
                assertEquals("{\"rtc\":{\"kind\":\"answer\",\"sdp\":\"v=0\"}}", message { it.startsWith("{\"rtc\"") })
                withTimeout(5000) { while (session.phase != DesktopSession.Phase.Live) delay(10) }
                assertNotNull("The WebSocket shows the desktop first", session.picture)

                val key = byteArrayOf(0, 0, 0, 1, 0x67, 0, 0, 0, 1, 0x65)
                val delta = byteArrayOf(0, 0, 0, 1, 0x41)
                rtc.events.frame(key, true) // Not before input can go with it.
                rtc.events.open()
                assertEquals("The open channel asks for a picture", 1, rtc.keyframes.get())
                rtc.events.frame(delta, false) // Nothing to decode it against.
                rtc.events.frame(key, true)
                take(video).let { assertArrayEquals(key, it.first); assertEquals("A fresh decoder", 1, it.second) }
                rtc.events.frame(delta, false)
                assertEquals(0, take(video).second)
                assertNull("The picture is the video now", session.picture)

                session.control(true)
                message { it.contains("human") }
                session.pointer(1f, 0f, 1)
                session.pointer(0f, 0f, 0)
                session.pointer(1f, 0f, 0)
                assertEquals("{\"k\":\"p\",\"x\":1,\"y\":0,\"b\":1}" to false, take(rtc.sent))
                assertEquals("The release is never dropped", "{\"k\":\"p\",\"x\":0,\"y\":0,\"b\":0}" to false, take(rtc.sent))
                assertEquals("A move may be", "{\"k\":\"p\",\"x\":1,\"y\":0,\"b\":0}" to true, take(rtc.sent))
                session.key(0xff0d)
                assertEquals("{\"k\":\"k\",\"d\":true,\"s\":65293}" to false, take(rtc.sent))
                assertEquals("{\"k\":\"k\",\"d\":false,\"s\":65293}" to false, take(rtc.sent))

                session.keyframe()
                assertEquals(2, rtc.keyframes.get())
                session.resized(640, 480)
                assertEquals(640 to 480, session.width to session.height)

                failDecoding = true
                rtc.events.frame(delta, false)
                assertEquals("A failed picture asks for another", 3, rtc.keyframes.get())
                rtc.events.frame(delta, false)
                rtc.events.frame(key, true)
                assertEquals(1, take(video).second)

                val lostAt = System.nanoTime()
                rtc.events.lost()
                withTimeout(10_000) { while (relay.connections.get() < 2 || session.phase != DesktopSession.Phase.Live) delay(10) }
                // The app's own reconnection is not a failure to back off from: the picture is frozen until it is back (#7829).
                val backMillis = (System.nanoTime() - lostAt) / 1_000_000
                assertTrue("The WebSocket showed the desktop again $backMillis ms after the loss", backMillis < 1000)
                assertTrue(rtc.closed)
                assertNotNull("The WebSocket shows the desktop again", session.picture)
                assertTrue(viewers.isEmpty())
                assertFalse("No WebRTC after it was lost", relay.messages.any { it.startsWith("{\"rtc\"") && it.contains("hello") })
                // The app reconnected on its own, so the person keeps the control they had (#7829).
                assertEquals("{\"t\":\"control\",\"owner\":\"human\"}", message { it.contains("\"t\":\"control\"") })
                withTimeout(5000) { while (!session.controlling) delay(10) }
            } finally { session.stop(); scope.cancel() }
        }
    }

    @Test fun inputEventsAreTheOnesNuphosDesktopSends() {
        assertEquals("{\"k\":\"p\",\"x\":65535,\"y\":300,\"b\":8}", rtcInput(RfbProtocol.pointer(8, 65535, 300)))
        assertEquals("{\"k\":\"k\",\"d\":false,\"s\":16777215}", rtcInput(RfbProtocol.key(0xffffff, false)))
    }
}

/** Loopback HTTP/WebSocket fixture: an RFB handshake and a raw frame, then any text frame [send] gives it. */
private class RtcRelay : AutoCloseable {
    private val server = ServerSocket(0, 4, InetAddress.getLoopbackAddress())
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val pool = Executors.newCachedThreadPool { r -> Thread(r, "desktop-rtc-fixture").apply { isDaemon = true } }
    @Volatile private var latest: OutputStream? = null
    val messages = LinkedBlockingQueue<String>()
    val connections = AtomicInteger()
    val url = "http://127.0.0.1:${server.localPort}"
    init { pool.execute { while (!server.isClosed) {
        val socket = try { server.accept() } catch (_: Exception) { break }
        sockets += socket
        pool.execute { handle(socket) }
    } } }
    @Synchronized fun send(text: String) {
        val body = text.toByteArray()
        val output = requireNotNull(latest)
        output.write(byteArrayOf(0x81.toByte()) + (if (body.size < 126) byteArrayOf(body.size.toByte()) else byteArrayOf(126, (body.size shr 8).toByte(), body.size.toByte())) + body)
        output.flush()
    }
    private fun handle(socket: Socket) {
        try { socket.use {
            val input = socket.getInputStream(); val output = socket.getOutputStream()
            fun line(): String {
                val bytes = java.io.ByteArrayOutputStream()
                while (true) { val b = input.read(); if (b < 0) throw java.io.EOFException(); if (b == 10) break; bytes.write(b) }
                return bytes.toString("US-ASCII").trimEnd('\r')
            }
            val request = line(); val headers = mutableMapOf<String, String>()
            while (true) { val l = line(); if (l.isEmpty()) break; headers[l.substringBefore(':').lowercase()] = l.substringAfter(':').trim() }
            if (request.startsWith("POST")) {
                repeat(headers["content-length"]?.toInt() ?: 0) { input.read() }
                val body = "{\"display\":1}"
                output.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray()); output.flush()
                return
            }
            val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((headers.getValue("sec-websocket-key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
            output.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
            latest = output
            send(String(Base64.getEncoder().encode("RFB 003.008\n".toByteArray() + byteArrayOf(1, 1) + RfbProtocol.be32(0) +
                RfbProtocol.be16(2) + RfbProtocol.be16(1) + ByteArray(16) + RfbProtocol.be32(0) +
                byteArrayOf(0, 0, 0, 1) + RfbProtocol.be16(0) + RfbProtocol.be16(0) +
                RfbProtocol.be16(2) + RfbProtocol.be16(1) + RfbProtocol.be32(0) +
                byteArrayOf(0, 0, (-1).toByte(), 0, 0, (-1).toByte(), 0, 0))))
            connections.incrementAndGet()
            fun byte(): Int = input.read().also { if (it < 0) throw java.io.EOFException() }
            while (true) {
                val opcode = byte() and 15; val header = byte(); var length = header and 127
                if (length == 126) length = (byte() shl 8) or byte()
                require(length <= 65535)
                val mask = if (header and 128 != 0) ByteArray(4) { byte().toByte() } else ByteArray(0)
                val body = ByteArray(length) { index -> (byte() xor if (mask.isEmpty()) 0 else mask[index % 4].toInt()).toByte() }
                if (opcode == 8) break
                if (opcode == 1) messages.put(body.toString(Charsets.UTF_8))
            }
        } } catch (_: Exception) { } finally { sockets -= socket }
    }
    override fun close() { server.close(); sockets.forEach { runCatching { it.close() } }; pool.shutdownNow() }
}
