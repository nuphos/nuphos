package ai.nuphos.android

import ai.nuphos.android.session.PostHogClient
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.posthog.android.PostHogAndroidConfig
import com.posthog.internal.PostHogNetworkStatus
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.GZIPInputStream
import kotlin.concurrent.thread

/** The real SDK, sending to a loopback server on the emulator: never PostHog. */
@RunWith(AndroidJUnit4::class)
class PostHogClientDeviceTest {
    private companion object {
        /** Where this SDK version sends captured events. */
        const val EVENTS = "/i/v1/analytics/events"
    }

    private val inst = InstrumentationRegistry.getInstrumentation()
    private val context = inst.targetContext.applicationContext
    private val queue = File(context.cacheDir, PostHogClient.QUEUE)
    private val received = CopyOnWriteArrayList<Pair<String, String>>()
    private lateinit var server: ServerSocket
    private lateinit var client: PostHogClient

    @Before fun before() {
        queue.deleteRecursively()
        server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            while (!server.isClosed) runCatching { server.accept().use { answer(it) } }
        }
    }

    @After fun after() {
        if (::client.isInitialized) inst.runOnMainSync { client.discard() }
        server.close()
    }

    private fun answer(socket: java.net.Socket) {
        val input = socket.getInputStream().buffered()
        val path = line(input).split(" ")[1]
        val headers = generateSequence { line(input).ifEmpty { null } }.associate { it.substringBefore(":").lowercase() to it.substringAfter(":").trim() }
        val body = if (headers["transfer-encoding"] == "chunked") chunks(input) else exactly(input, headers["content-length"]?.toInt() ?: 0)
        received += path to (if (headers["content-encoding"] == "gzip") GZIPInputStream(body.inputStream()).readBytes() else body).decodeToString()
        socket.getOutputStream().run {
            write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 14\r\nConnection: close\r\n\r\n{\"results\":{}}".toByteArray())
            flush()
        }
    }

    private fun line(input: InputStream): String {
        val text = ByteArrayOutputStream()
        while (true) when (val byte = input.read()) {
            -1, '\n'.code -> return text.toString().trimEnd('\r')
            else -> text.write(byte)
        }
    }

    private fun exactly(input: InputStream, size: Int) = ByteArray(size).also { java.io.DataInputStream(input).readFully(it) }

    private fun chunks(input: InputStream): ByteArray {
        val body = ByteArrayOutputStream()
        while (true) {
            val size = line(input).substringBefore(";").toInt(16)
            body.write(exactly(input, size)); line(input)
            if (size == 0) return body.toByteArray()
        }
    }

    /** The shipping settings, but for where it sends and how many events make a batch. */
    private fun start(batch: Int) {
        client = PostHogClient(context) {
            val shipping = PostHogClient.onboardingOnly()
            PostHogAndroidConfig("synthetic-token", "http://127.0.0.1:${server.localPort}").apply {
                captureApplicationLifecycleEvents = shipping.captureApplicationLifecycleEvents
                captureScreenViews = shipping.captureScreenViews
                captureDeepLinks = shipping.captureDeepLinks
                capturePushNotificationSubscriptions = shipping.capturePushNotificationSubscriptions
                capturePushNotificationOpened = shipping.capturePushNotificationOpened
                captureElementInteractions = shipping.captureElementInteractions
                captureRageClicks = shipping.captureRageClicks
                captureDeadClicks = shipping.captureDeadClicks
                sessionReplay = shipping.sessionReplay
                surveys = shipping.surveys
                preloadFeatureFlags = shipping.preloadFeatureFlags
                sendFeatureFlagEvent = shipping.sendFeatureFlagEvent
                setDefaultPersonProperties = shipping.setDefaultPersonProperties
                disableGeoIp = shipping.disableGeoIp
                errorTrackingConfig.autoCapture = shipping.errorTrackingConfig.autoCapture
                errorTrackingConfig.captureNativeCrashes = shipping.errorTrackingConfig.captureNativeCrashes
                personProfiles = shipping.personProfiles
                shipping.beforeSendList.forEach { addBeforeSend(it) }
                flushAt = batch
                // Always connected and silent: the SDK's own one sends what waits, however few, as soon as it hears of a network.
                networkStatus = object : PostHogNetworkStatus { override fun isConnected() = true }
            }
        }
    }

    private fun capture(event: String, user: String = "user-1") =
        inst.runOnMainSync { client.capture(event, user, mapOf("step" to "bots")) }

    private fun events() = received.filter { it.first == EVENTS }
        .flatMap { Json.parseToJsonElement(it.second).jsonObject["batch"]!!.jsonArray }.map { it.jsonObject }

    /** Every request but the SDK reading its remote settings, whatever path it takes. */
    private fun sent() = received.map { it.first }.filterNot { it.endsWith("/config") }

    private fun waitFor(what: String, met: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 20_000
        while (!met()) {
            assertTrue("$what; received ${received.map { it.first }}", SystemClock.uptimeMillis() < deadline)
            Thread.sleep(50)
        }
    }

    private fun waiting() = queue.walk().filter { it.extension == "event" }.toList()

    @Test fun onlyTheOnboardingEventsAreSentEachNamingItsAccount() {
        start(batch = 1)
        capture("onboarding_step_viewed")
        capture("some_other_event")
        capture("onboarding_step_completed", user = "user-2")
        waitFor("Both events are sent") { events().size >= 2 }
        inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME)
        Thread.sleep(3_000)
        assertEquals(listOf("onboarding_step_viewed" to "user-1", "onboarding_step_completed" to "user-2"),
            events().map { it["event"]!!.jsonPrimitive.content to it["distinct_id"]!!.jsonPrimitive.content })
        assertEquals("bots", events().first()["properties"]!!.jsonObject["step"]!!.jsonPrimitive.content)
        assertEquals("Each event asks PostHog for no GeoIP lookup", listOf("true", "true"),
            events().map { it["properties"]!!.jsonObject["\$geoip_disable"]?.jsonPrimitive?.content })
        // The SDK reads its remote settings once; there is no feature flag, replay or survey request.
        assertEquals(emptyList<String>(), sent().filterNot { it == EVENTS })
    }

    @Test fun turningOffDropsWhatIsWaitingAndOnAgainStartsAnew() {
        start(batch = 20)
        capture("onboarding_step_viewed")
        capture("onboarding_step_completed")
        waitFor("Both events wait in ${PostHogClient.QUEUE}") { waiting().size == 2 }
        inst.runOnMainSync { client.discard() }
        Thread.sleep(3_000)
        assertEquals("Requests sent after the switch went off", emptyList<String>(), sent())
        assertEquals("Events still waiting", emptyList<File>(), waiting())
        capture("onboarding_step_skipped")
        waitFor("The next event is captured") { waiting().size == 1 }
        assertEquals(emptyList<String>(), sent())
    }

    @Test fun turningOffDropsEventsAnEarlierLaunchLeft() {
        val left = File(queue, "synthetic-token/earlier.event").apply { parentFile!!.mkdirs(); writeText("{}") }
        start(batch = 20)
        inst.runOnMainSync { client.discard() }
        assertTrue("Still waiting: $left", !left.exists())
        assertEquals("The SDK was started only to drop events", emptyList<Any>(), received.toList())
    }
}
