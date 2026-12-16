package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * Synthetic Bot chat only: the Bot's computer is the owner's paused Box. The chat says Paused, a post wakes
 * the computer under "Starting computer…" and goes out once it is up, or offers Retry, as on iOS. Never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class BotWakeFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val token = "synthetic-bot-wake"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val checks = CopyOnWriteArrayList<Boolean>()
    /** The computer is up from the check after this many. */
    @Volatile private var onlineAfter = Int.MAX_VALUE
    private val posts = CopyOnWriteArrayList<String>()
    /** When set, the viewer posted again after the Bot's answer, at this time. */
    @Volatile private var lastMine: String? = null
    private val reads = AtomicInteger()
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private var savedInterval = 0L
    private var savedChecks = 0
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun post(id: String, sender: String, text: String, at: String) =
        """{"id":"$id","role":"user","metadata":{"version":1,"sender":$sender,"sentAt":"$at"},"parts":[{"type":"text","text":"$text"}]}"""
    private fun detail(): String {
        val viewer = """{"type":"user","id":"viewer","displayName":"Preview User"}"""
        val bot = """{"type":"agent","id":"bot-1","displayName":"Release Lead"}"""
        val sent = posts.mapIndexed { i, id -> "," + post(id, viewer, "Ship the release notes", "2026-11-03T09:1$i:00Z") }.joinToString("")
        val recent = lastMine?.let { "," + post("p3", viewer, "Here is the 2.4 diff.", it) }.orEmpty()
        val messages = post("p1", viewer, "Can you draft the 2.4 notes?", "2026-11-03T09:01:00Z") + "," +
            post("p2", bot, "On it. I'll post them here.", "2026-11-03T09:02:00Z") + recent + sent
        val count = 2 + (if (lastMine != null) 1 else 0) + posts.size
        return """{"kind":"channel","title":"Release Lead","faces":[{"id":"bot-1","name":"Release Lead","agent":{"avatar":"05"}}],"transcriptUpdatedAt":"t$count","messageCount":$count,"activitySeq":$count,"messages":[$messages]}"""
    }
    private fun online() = checks.size > onlineAfter

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot-wake-fixture", mode)
        }
        savedInterval = ChannelSession.wakeCheckMs; savedChecks = ChannelSession.wakeChecks
        ChannelSession.wakeCheckMs = 700L; ChannelSession.wakeChecks = 3
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent-runtimes/local_rt/status") -> {
                    checks += request.url.queryParameter("wake") == "1"
                    """{"online":${online()}}"""
                }
                path.endsWith("/channel-messages") && request.method == "POST" -> {
                    val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                    posts += Regex("\"id\":\"([^\"]+)\"").find(sent)!!.groupValues[1]
                    "{}"
                }
                path.endsWith("/agent/conversations/chat-a") -> { reads.incrementAndGet(); detail() }
                path.endsWith("/agent/conversations/bot-1") ->
                    """{"sessionId":"bot-1","title":"Release Lead","isOwner":true,"agentRuntime":"claude-code","runtimeId":"local_rt","messages":[]}"""
                path.endsWith("/agents") -> {
                    val presence = if (online()) """{"state":"online"}""" else """{"state":"offline","reason":"computer_offline"}"""
                    """{"agents":[{"sessionId":"bot-1","title":"Release Lead","ownerId":"viewer","avatar":"05","presence":$presence}]}"""
                }
                path.endsWith("/agent-runtimes") ->
                    """{"runtimes":[{"id":"local_rt","provider":"claude-code","label":"Claude Code","status":"active","kind":"local","local":{"deviceId":"box-1","deviceLabel":"Fixture Box","online":false}}]}"""
                path.endsWith("/agent/devices") ->
                    """{"devices":[{"deviceId":"box-1","label":"Fixture Box","online":false,"box":{"state":"paused"},"access":"owner"}]}"""
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/read") -> """{"activitySeq":1,"readSeq":1,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot_wake_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync {
            savedAccess = access().value
            // Signed in as the Bot's owner, through the app's own restore: only the owner wakes its computer.
            auth = AuthSession(app, tokens); auth.restore()
        }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        // The composer takes text once shares are bound to the account, as after a real sign-in.
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(auth.user!!.id) }
        inst.runOnMainSync {
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        ChannelSession.wakeCheckMs = savedInterval; ChannelSession.wakeChecks = savedChecks
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    /** Whether the chat is on screen; off, it is left as the Back button leaves it, and the store keeps its session. */
    private val shown = androidx.compose.runtime.mutableStateOf(true)

    private fun render() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    if (shown.value) ChannelScreen("chat-a", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        compose.waitUntil(10_000) { has("Can you draft the 2.4 notes?") }
    }
    private fun has(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
    private fun tagged(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun send(text: String) {
        compose.onNode(hasSetTextAction()).performTextInput(text)
        compose.onNodeWithContentDescription("Send").performClick()
    }

    @Test fun aPausedComputerSaysPausedInsteadOfTheOfflineStrip() {
        render()
        compose.waitUntil(10_000) { has("Paused") }
        compose.onNodeWithTag("bot-state", useUnmergedTree = true).assertTextEquals("Paused")
        assertFalse("The offline strip gives way to the wake", tagged("offline-strip"))
        capture("1-paused")
    }

    @Test fun aPostWakesTheComputerThenGoesOut() {
        onlineAfter = 2
        render()
        compose.waitUntil(10_000) { has("Paused") }
        send("Ship the release notes")
        compose.waitUntil(5_000) { tagged("channel-wake") }
        // Over the held post, and in the subtitle; the composer waits.
        assertEquals(2, compose.onAllNodesWithText("Starting computer…").fetchSemanticsNodes().size)
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        assertTrue(posts.isEmpty())
        capture("2-starting")
        compose.waitUntil(10_000) { posts.isNotEmpty() }
        compose.waitUntil(10_000) { !tagged("channel-wake") }
        // The first check woke it; the rest only asked.
        assertEquals(listOf(true, false, false), checks.toList())
        assertEquals(1, posts.size)
        capture("3-sent")
    }

    @Test fun aComputerThatStaysDownOffersRetry() {
        render()
        compose.waitUntil(10_000) { has("Paused") }
        send("Ship the release notes")
        compose.waitUntil(10_000) { has("Couldn’t wake the computer.") }
        assertEquals(1 + 3, checks.size)
        assertTrue(posts.isEmpty())
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        capture("4-failed")
        onlineAfter = checks.size
        compose.onNodeWithTag("channel-wake-retry").performClick()
        compose.waitUntil(10_000) { posts.isNotEmpty() }
        compose.waitUntil(10_000) { !tagged("channel-wake") }
        assertTrue("Retry wakes it again", checks[4])
    }

    /** Your post a minute ago and the one that wakes the computer share a run, but the line between them keeps them apart. */
    @Test fun theWakeLineKeepsTheRunsGapFromThePostAbove() {
        val mine = java.time.Instant.now().minusSeconds(60)
        lastMine = mine.toString()
        render()
        compose.waitUntil(10_000) { has("Paused") && has("Here is the 2.4 diff.") }
        send("Ship the release notes")
        compose.waitUntil(5_000) { tagged("channel-wake") }
        val wake = compose.onNodeWithTag("channel-wake", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val above = compose.onAllNodesWithTag("channel-bubble", useUnmergedTree = true).fetchSemanticsNodes()
            .map { it.boundsInRoot }.filter { it.bottom <= wake.top }.maxBy { it.bottom }
        val gap = with(compose.density) { (wake.top - above.bottom).toDp() }
        // Just after midnight the post above is yesterday's, and the new day's time row sits in the gap.
        val zone = java.time.ZoneId.systemDefault()
        assumeTrue(mine.atZone(zone).toLocalDate() == java.time.LocalDate.now(zone))
        assertEquals("The run's 6 dp, not the 2 where bubbles meet", 6f, gap.value, 0.5f)
        capture("7-in-a-run")
    }

    @Test fun aFailedWakeLeftAndOpenedAgainStillRetries() {
        render()
        compose.waitUntil(10_000) { has("Paused") }
        send("Ship the release notes")
        compose.waitUntil(10_000) { has("Couldn’t wake the computer.") }
        // Left with the post held, then opened again: the same chat, Retry still over the post.
        compose.runOnIdle { shown.value = false }
        compose.waitUntil(5_000) { !has("Couldn’t wake the computer.") }
        compose.runOnIdle { shown.value = true }
        compose.waitUntil(10_000) { has("Couldn’t wake the computer.") }
        capture("5-returned")
        onlineAfter = checks.size
        compose.onNodeWithTag("channel-wake-retry").performClick()
        compose.waitUntil(10_000) { posts.isNotEmpty() }
        compose.waitUntil(10_000) { !tagged("channel-wake") }
        assertEquals(1, posts.size)
        // The chat is usable again.
        compose.onNodeWithContentDescription("Send").assertExists()
        send("And the changelog")
        compose.waitUntil(10_000) { posts.size == 2 }
        capture("6-retried")
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val directory = File(inst.targetContext.applicationContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        val mode = if (dark) "dark" else "light"
        File(directory, "bot-wake-$name-$mode.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
