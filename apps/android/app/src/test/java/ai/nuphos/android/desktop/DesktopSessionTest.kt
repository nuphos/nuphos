package ai.nuphos.android.desktop

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Test

class DesktopSessionTest {
    @Test fun computerDesktopUsesRuntimeRouteForOpenAndAttach() = runBlocking {
        val requests = java.util.concurrent.LinkedBlockingQueue<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.use {
                requests.add("${exchange.requestMethod} ${exchange.requestURI.rawPath}")
                if (exchange.requestMethod == "POST") {
                    val body = "{\"display\":7}".toByteArray()
                    exchange.sendResponseHeaders(200, body.size.toLong())
                    exchange.responseBody.write(body)
                } else {
                    exchange.sendResponseHeaders(404, -1)
                }
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val session = DesktopSession(
            "synthetic", "team", "host/id", scope, { true },
            OkHttpClient(), "http://127.0.0.1:${server.address.port}", runtimeTarget = true, unreachable = "offline"
        )
        try {
            session.start()
            withContext(Dispatchers.IO) {
                assertEquals("POST /teams/team/runtime-desktop/runtime/host%2Fid", requests.poll(3, TimeUnit.SECONDS))
                assertEquals("GET /teams/team/runtime-desktop/runtime/host%2Fid/7", requests.poll(3, TimeUnit.SECONDS))
            }
        } finally {
            session.stop()
            scope.cancel()
            server.stop(0)
        }
    }

    @Test fun existingDisplayAttachesWithoutCreatingAnotherDisplay() = runBlocking {
        val request = java.util.concurrent.LinkedBlockingQueue<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.use {
                request.add("${exchange.requestMethod} ${exchange.requestURI.rawPath}")
                exchange.sendResponseHeaders(404, -1)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val session = DesktopSession(
            "synthetic", "team", "chat", scope, { true },
            OkHttpClient(), "http://127.0.0.1:${server.address.port}",
            timing = DesktopTiming(maxFailures = 1), existingDisplay = 0, unreachable = "offline"
        )
        try {
            session.start()
            withContext(Dispatchers.IO) {
                assertEquals("GET /teams/team/runtime-desktop/chat/0", request.poll(3, TimeUnit.SECONDS))
            }
        } finally {
            session.stop()
            scope.cancel()
            server.stop(0)
        }
    }

    @Test fun aCardsComputerIsNamedBesideTheDisplayItAttaches() = runBlocking {
        val requests = java.util.concurrent.LinkedBlockingQueue<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.use {
                val query = exchange.requestURI.rawQuery
                requests.add("${exchange.requestMethod} ${exchange.requestURI.rawPath}" + if (query == null) "" else "?$query")
                exchange.sendResponseHeaders(404, -1)
            }
        }
        server.start()
        val endpoint = "http://127.0.0.1:${server.address.port}"
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        fun session(device: String?) = DesktopSession(
            "synthetic", "team", "chat", scope, { true },
            OkHttpClient(), endpoint, timing = DesktopTiming(maxFailures = 1),
            existingDisplay = 2, device = device, unreachable = "offline"
        )
        val named = session("mac-2")
        val own = session(null)
        try {
            named.start()
            withContext(Dispatchers.IO) {
                // Display numbers are per computer: the card's own computer has to be named.
                assertEquals(
                    "GET /teams/team/runtime-desktop/chat/2?device=mac-2&binary=1",
                    requests.poll(3, TimeUnit.SECONDS),
                )
            }
            named.stop()
            own.start()
            withContext(Dispatchers.IO) {
                // Without a card's computer, the conversation's own computer, as before.
                assertEquals("GET /teams/team/runtime-desktop/chat/2?binary=1", requests.poll(3, TimeUnit.SECONDS))
            }
        } finally {
            named.stop()
            own.stop()
            scope.cancel()
            server.stop(0)
        }
    }

    @Test fun browserTabAttachesToItsOwnStreamWithoutOpeningADesktop() = runBlocking {
        val requests = java.util.concurrent.LinkedBlockingQueue<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.use {
                requests.add("${exchange.requestMethod} ${exchange.requestURI}")
                exchange.sendResponseHeaders(404, -1)
            }
        }
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val session = DesktopSession(
            "synthetic", "team", "chat", scope, { true },
            OkHttpClient(), "http://127.0.0.1:${server.address.port}",
            timing = DesktopTiming(maxFailures = 1), browserTab = BrowserTabTarget("tab/id", androidx.compose.ui.unit.IntSize(320, 640)), unreachable = "offline"
        )
        try {
            session.start()
            withContext(Dispatchers.IO) {
                assertEquals("GET /teams/team/browser-tabs/chat/tab%2Fid/view?w=320&h=640&binary=1", requests.poll(3, TimeUnit.SECONDS))
            }
        } finally {
            session.stop()
            scope.cancel()
            server.stop(0)
        }
    }

    @Test fun revokedOwnerCannotOpenOrTakeControl()=runBlocking {
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Default)
        val session=DesktopSession("synthetic","team","chat",scope,{false},OkHttpClient(),"http://127.0.0.1:1",unreachable="offline")
        session.start();session.control(true);session.type("not authorized")
        assertEquals(DesktopSession.Phase.Closed,session.phase);assertFalse(session.controlling);scope.cancel()
    }
    @Test fun ownerChangeDuringOpenCannotAttachTheReturnedDesktop()=runBlocking {
        val entered=CountDownLatch(1);val reply=CountDownLatch(1);val attaches=AtomicInteger();val allowed=AtomicBoolean(true)
        val server=HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        server.createContext("/") { exchange ->
            if(exchange.requestMethod=="GET")attaches.incrementAndGet()
            entered.countDown();reply.await(3,TimeUnit.SECONDS)
            val bytes="{\"display\":1}".toByteArray()
            runCatching { exchange.sendResponseHeaders(200,bytes.size.toLong());exchange.responseBody.use { it.write(bytes) } };exchange.close()
        }
        server.start();val scope=CoroutineScope(SupervisorJob()+Dispatchers.Default)
        val session=DesktopSession("synthetic","team","chat",scope,{allowed.get()},OkHttpClient(),"http://127.0.0.1:${server.address.port}",unreachable="offline")
        try {
            session.start();assertTrue(withContext(Dispatchers.IO){entered.await(3,TimeUnit.SECONDS)})
            allowed.set(false);session.stop();reply.countDown();delay(150)
            assertEquals(0,attaches.get());assertFalse(session.controlling);assertEquals(DesktopSession.Phase.Closed,session.phase)
        } finally {reply.countDown();session.stop();scope.cancel();server.stop(0)}
    }
    /** The error at the instant phase becomes Failed, read by a write observer on the thread that writes it. */
    private fun errorWhenFailed(session: DesktopSession): List<String?> {
        val seen=java.util.concurrent.CopyOnWriteArrayList<String?>()
        val observer=androidx.compose.runtime.snapshots.Snapshot.registerGlobalWriteObserver {
            if(seen.isEmpty() && session.phase==DesktopSession.Phase.Failed) seen.add(session.error)
        }
        try { session.start(); runBlocking { withTimeout(5000){while(session.phase!=DesktopSession.Phase.Failed)delay(10)} } }
        finally { observer.dispose(); session.stop() }
        return seen
    }
    @Test fun aRefusedDesktopIsNeverFailedWithoutItsError() {
        val server=HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        server.createContext("/") { exchange ->exchange.sendResponseHeaders(403,-1);exchange.close() };server.start()
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Default)
        try {
            val seen=errorWhenFailed(DesktopSession("synthetic","team","chat",scope,{true},OkHttpClient(),"http://127.0.0.1:${server.address.port}",unreachable="offline"))
            assertEquals("Failed was never observed",1,seen.size)
            assertNotNull("Failed was shown before its error",seen.single())
        } finally {scope.cancel();server.stop(0)}
    }
    @Test fun anUnreachableDesktopIsNeverFailedWithoutItsError() {
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Default)
        try {
            val seen=errorWhenFailed(DesktopSession("synthetic","team","chat",scope,{true},OkHttpClient(),"http://127.0.0.1:1",DesktopTiming(maxFailures=1),unreachable="offline"))
            assertEquals("Failed was never observed",1,seen.size)
            assertNotNull("Failed was shown before its error",seen.single())
        } finally {scope.cancel()}
    }
    @Test fun backendRefusalIsVisibleAndDoesNotRetryOrControl()=runBlocking {
        val hits=AtomicInteger();val server=HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        server.createContext("/") { exchange ->hits.incrementAndGet();exchange.sendResponseHeaders(403,-1);exchange.close() };server.start()
        val scope=CoroutineScope(SupervisorJob()+Dispatchers.Default)
        val session=DesktopSession("synthetic","team","chat",scope,{true},OkHttpClient(),"http://127.0.0.1:${server.address.port}",unreachable="offline")
        try {
            session.start();withTimeout(3000){while(session.phase!=DesktopSession.Phase.Failed)delay(10)}
            assertEquals(1,hits.get());assertFalse(session.controlling);assertTrue(session.error!!.contains("not available"))
        } finally {session.stop();scope.cancel();server.stop(0)}
    }
}
