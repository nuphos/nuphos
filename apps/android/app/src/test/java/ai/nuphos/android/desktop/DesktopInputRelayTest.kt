package ai.nuphos.android.desktop

import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.*
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Test

class DesktopInputRelayTest {
    @Test fun watchingTakeoverAndHandbackUseTheRealWebSocketTransport() = runBlocking {
        InputRelay().use { relay ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val session = DesktopSession("synthetic", "team", "chat", scope, { true }, OkHttpClient(), relay.url,unreachable="offline")
            val seen = mutableListOf<String>()
            suspend fun received(predicate: (String) -> Boolean): String = withTimeout(3000) {
                while (true) {
                    val item = withContext(Dispatchers.IO) { relay.messages.poll(100, TimeUnit.MILLISECONDS) }
                    if (item != null) { seen += item; if (predicate(item)) return@withTimeout item }
                }
                @Suppress("UNREACHABLE_CODE") ""
            }
            fun pointer(text: String) = runCatching { Base64.getDecoder().decode(text) }
                .getOrNull()?.takeIf { it.size == 6 && it[0].toInt() == 5 }
            try {
                session.start()
                withTimeout(3000) { while (session.phase != DesktopSession.Phase.Live) delay(10) }
                assertArrayEquals(intArrayOf(0xffff0000.toInt(), 0xff00ff00.toInt()), session.picture)
                session.pointer(1f, 0f, 1) // Watch-only input must never reach the socket.
                session.control(true)
                received { it.contains("human") }.also { assertEquals("{\"t\":\"control\",\"owner\":\"human\"}", it) }
                assertFalse(seen.any { pointer(it) != null })
                session.pointer(1f, 0f, 1)
                val down = pointer(received { pointer(it) != null })!!
                assertArrayEquals(byteArrayOf(5, 1, 0, 1, 0, 0), down)
                session.control(false)
                assertEquals(0, pointer(received { pointer(it) != null })!![1].toInt())
                received { it.contains("agent") }
                assertFalse(session.controlling)
                seen.clear()
                session.pointer(0f, 0f, 1)
                session.keyframe() // Barrier: the next framebuffer request follows the rejected click.
                received { runCatching { Base64.getDecoder().decode(it).first().toInt() == 3 }.getOrDefault(false) }
                assertFalse(seen.any { pointer(it) != null })
            } finally { session.stop(); scope.cancel() }
        }
    }

    @Test fun thePersonKeepsControlWhenTheWebSocketDropsAndComesBack() = runBlocking {
        InputRelay().use { relay ->
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            // Each refused connection is one failed attempt, not retried underneath.
            val calls = OkHttpClient.Builder().retryOnConnectionFailure(false).build()
            val session = DesktopSession("synthetic", "team", "chat", scope, { true }, calls, relay.url, unreachable = "offline")
            suspend fun asked(text: String) = withTimeoutOrNull(3000) {
                while (withContext(Dispatchers.IO) { relay.messages.poll(100, TimeUnit.MILLISECONDS) }?.contains(text) != true) Unit
            } != null
            try {
                session.start()
                withTimeout(3000) { while (session.phase != DesktopSession.Phase.Live) delay(10) }
                session.control(true)
                assertTrue("The first connection asks for control", asked("\"owner\":\"human\""))
                // The network goes away with the connection, and the first attempt to come back fails too (#7902).
                relay.messages.clear(); relay.refuse.set(1); relay.drop()
                val back = withTimeoutOrNull(15_000) { while (relay.upgrades.get() < 2 || session.phase != DesktopSession.Phase.Live) delay(10) }
                assertNotNull("The desktop shows again over a new WebSocket", back)
                assertTrue("The new connection asks for the control the person held", asked("\"owner\":\"human\""))
                assertTrue(session.controlling)
            } finally { session.stop(); scope.cancel() }
        }
    }
}

/** Loopback HTTP/WebSocket fixture, including an RFB handshake and a raw frame. */
/** With [dropsAfterPicture], each connection closes once its picture has been shown: a computer that was live and goes away. */
internal class InputRelay(private val dropsAfterPicture: Boolean = false) : AutoCloseable {
    private val server = ServerSocket(0, 4, InetAddress.getLoopbackAddress())
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val pool = Executors.newFixedThreadPool(2) { r -> Thread(r, "desktop-input-fixture").apply { isDaemon = true } }
    val messages = LinkedBlockingQueue<String>()
    val upgrades = java.util.concurrent.atomic.AtomicInteger()
    /** How many of the next connections are closed at once, as when the network is gone. */
    val refuse = java.util.concurrent.atomic.AtomicInteger()
    /** How many of the next open requests answer 404, as while the computer is coming back. */
    val notFound = java.util.concurrent.atomic.AtomicInteger()
    /** Why open requests answer 409 while set, as a computer that cannot show its desktop does; empty for an answer without a body. */
    @Volatile var openRefusal: String? = null
    /** What connections answer instead of upgrading while set: a status, and any header after it. */
    @Volatile var upgradeRefusal: String? = null
    val refusedUpgrades = java.util.concurrent.atomic.AtomicInteger()
    val url = "http://127.0.0.1:${server.localPort}"
    init { pool.execute { while (!server.isClosed) {
        val socket = try { server.accept() } catch (_: Exception) { break }
        if (refuse.getAndUpdate { maxOf(0, it - 1) } > 0) { socket.close(); continue }
        sockets += socket
        pool.execute { handle(socket) }
    } } }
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
                val missing = notFound.getAndUpdate { maxOf(0, it - 1) } > 0
                val reason = openRefusal ?: "Conversation desktop not found".takeIf { missing }
                val body = if (reason == "") "" else if (reason != null) "{\"error\":{\"message\":\"$reason\"}}" else "{\"display\":1}"
                output.write("HTTP/1.1 ${if (openRefusal != null) "409 Conflict" else if (missing) "404 Not Found" else "200 OK"}\r\nContent-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body".toByteArray()); output.flush()
            } else if (upgradeRefusal != null) {
                refusedUpgrades.incrementAndGet()
                output.write("HTTP/1.1 $upgradeRefusal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()); output.flush()
            } else {
                val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((headers.getValue("sec-websocket-key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
                output.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
                val data = "RFB 003.008\n".toByteArray() + byteArrayOf(1, 1) + RfbProtocol.be32(0) +
                    RfbProtocol.be16(2) + RfbProtocol.be16(1) + ByteArray(16) + RfbProtocol.be32(0) +
                    byteArrayOf(0, 0, 0, 1) + RfbProtocol.be16(0) + RfbProtocol.be16(0) +
                    RfbProtocol.be16(2) + RfbProtocol.be16(1) + RfbProtocol.be32(0) +
                    byteArrayOf(0, 0, (-1).toByte(), 0, 0, (-1).toByte(), 0, 0)
                val text = Base64.getEncoder().encode(data)
                output.write(byteArrayOf(0x81.toByte(), text.size.toByte()) + text); output.flush()
                upgrades.incrementAndGet()
                fun byte(): Int = input.read().also { if (it < 0) throw java.io.EOFException() }
                while (true) {
                    val opcode = byte() and 15; val header = byte(); var length = header and 127
                    if (length == 126) length = (byte() shl 8) or byte()
                    require(length <= 65535)
                    val mask = if (header and 128 != 0) ByteArray(4) { byte().toByte() } else ByteArray(0)
                    val body = ByteArray(length) { index -> (byte() xor if (mask.isEmpty()) 0 else mask[index % 4].toInt()).toByte() }
                    if (opcode == 8) break
                    if (opcode == 1) {
                        messages.put(body.toString(Charsets.UTF_8))
                        // The client asks for the next update only after it has shown this one.
                        if (dropsAfterPicture && runCatching { Base64.getDecoder().decode(body).let { it[0].toInt() == 3 && it[1].toInt() == 1 } }.getOrDefault(false)) return@use
                    }
                }
            }
        } } catch (_: Exception) { } finally { sockets -= socket }
    }
    /** Every open connection goes away at once. */
    fun drop() = sockets.forEach { runCatching { it.close() } }
    override fun close() { server.close(); sockets.forEach { runCatching { it.close() } }; pool.shutdownNow() }
}
