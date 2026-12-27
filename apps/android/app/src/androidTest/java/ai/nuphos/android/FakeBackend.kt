package ai.nuphos.android

import ai.nuphos.android.data.BackendOrigin
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import org.junit.Assert.assertTrue

/** A backend on the device itself, bound to a synthetic token, so a test never reaches a real one. */
internal class FakeBackend(private val answer: (method: String, target: String) -> Pair<Int, String>) : AutoCloseable {
    private val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
    val token = "fake-backend-${UUID.randomUUID().toString().take(8)}"
    val requests = CopyOnWriteArrayList<String>()

    init {
        val origin = "http://127.0.0.1:${server.localPort}"
        assertTrue("never production", origin != BackendOrigin.DEFAULT)
        BackendOrigin.bind(token, origin)
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) {
                    socket.use { client ->
                        val input = BufferedInputStream(client.getInputStream())
                        val line = readLine(input) ?: return@use
                        var length = 0
                        while (true) {
                            val header = readLine(input) ?: break
                            if (header.isEmpty()) break
                            if (header.startsWith("Content-Length:", ignoreCase = true)) {
                                length = header.substringAfter(":").trim().toIntOrNull() ?: 0
                            }
                        }
                        if (length > 0) DataInputStream(input).readFully(ByteArray(length))
                        val method = line.substringBefore(" ")
                        val target = line.split(" ").getOrElse(1) { "/" }.trimStart('/')
                        requests += "$method $target"
                        val (status, body) = answer(method, target)
                        val bytes = body.toByteArray()
                        client.getOutputStream().apply {
                            write("HTTP/1.1 $status OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            write(bytes)
                            flush()
                        }
                    }
                }
            }
        }
    }

    private fun readLine(input: BufferedInputStream): String? {
        val line = StringBuilder()
        while (true) {
            val next = input.read()
            if (next < 0) return if (line.isEmpty()) null else line.toString()
            if (next == '\n'.code) return line.toString().trimEnd('\r')
            line.append(next.toChar())
        }
    }

    override fun close() { runCatching { server.close() } }
}
