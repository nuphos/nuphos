package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.ChannelPostJump
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.LaunchChats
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
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * A chat opened at an older message, as from an Inbox mention, stays unread until its newest post is
 * on screen, and leaving it forgets the message. Synthetic chat only; never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class ChannelOpenedAtMessageFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-opened-at-message"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    /** The chat's read waits here; open unless a test holds it. */
    @Volatile private var held = CountDownLatch(0)
    private val fullReads = AtomicInteger()
    private val marked = AtomicInteger()
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private lateinit var nav: NavHostController
    private var savedAccess: Any? = null

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    /** The chat has one more post, "Review note 61". */
    @Volatile private var newer = false
    /** How many posts the chat has. */
    @Volatile private var total = 60
    private val count get() = if (newer) 61 else total

    private fun posts(count: Int) = (1..count).joinToString(",") { i ->
        """{"id":"p$i","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"maya","displayName":"Maya Chen"},"sentAt":"2026-11-03T${if (i > 60) "10" else "09"}:${((i - 1) % 60).toString().padStart(2, '0')}:00Z"},"parts":[{"type":"text","text":"Review note $i"}]}"""
    }
    private fun detail(count: Int = this.count) = """{"kind":"channel","title":"design-review","transcriptUpdatedAt":"t$count","messageCount":$count,"activitySeq":$count,"readSeq":1,"messages":[${posts(count)}]}"""

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("opened-at-message-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/chat-a/read") -> { sent(request); val seq = count; """{"activitySeq":$seq,"readSeq":$seq,"unread":false}""" }
                path.endsWith("/agent/conversations/chat-a") -> {
                    if (request.url.queryParameter("tail") != "1") { fullReads.incrementAndGet(); held.await(20, TimeUnit.SECONDS) }
                    detail()
                }
                path.endsWith("/agent/conversations/chat-a/agents") -> """{"agents":[]}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("opened_at_message_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        inst.runOnMainSync {
            savedAccess = access().value
            // Signed out first: signing out revokes AI access, which the chat then needs.
            auth = AuthSession(app, tokens); auth.signOut()
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        held.countDown()
        inst.runOnMainSync {
            ChannelPostJump.pending.clear()
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        LaunchChats.cache(inst.targetContext).forget(token)
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun show() = compose.setContent {
        NuphosTheme {
            CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                nav = rememberNavController()
                NavHost(nav, "home") {
                    composable("home") { Text("The Inbox") }
                    composable("chat") { ChannelScreen("chat-a", onBack = { nav.popBackStack() }, onLink = {}) }
                    composable("task") { Text("A Task") }
                }
            }
        }
    }

    private fun open(at: String? = null) = compose.runOnIdle {
        at?.let { ChannelPostJump.pending["chat-a"] = it }
        note("opened at ${at ?: "its newest post"}")
        nav.navigate("chat")
    }

    private fun waitFor(text: String) {
        compose.waitUntil(12_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithText(text).assertIsDisplayed()
        note("on screen: $text")
    }

    /** What the reader did and each read marker sent, in order, for a failure to show. */
    private val history = java.util.Collections.synchronizedList(mutableListOf<String>())
    private val started = System.nanoTime()

    private fun note(what: String) {
        val line = "+${(System.nanoTime() - started) / 1_000_000} ms $what"
        history += line
        android.util.Log.i("OpenedAtMessage", line)
    }

    private fun sent(request: okhttp3.Request) {
        val body = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
        note("read marker ${marked.incrementAndGet()}: seq ${Regex("\"seq\":([0-9]+)").find(body)?.groupValues?.get(1)}")
    }

    /** Longer than one poll, which would mark the chat too. */
    private fun assertStaysUnread() {
        Thread.sleep(5_000)
        compose.waitForIdle()
        assertEquals("Read before its newest post was on screen: $history", 0, marked.get())
    }

    /** Marked once, up to its newest activity, and not again by the next poll. */
    private fun assertReadOnce(seq: Int = 60) {
        val end = System.nanoTime() + 12_000_000_000
        while (marked.get() == 0 && System.nanoTime() < end) { compose.waitForIdle(); Thread.sleep(50) }
        Thread.sleep(5_000)
        compose.waitForIdle()
        val markers = history.toList().filter { "read marker" in it }.map { it.substringAfter("read marker ") }
        assertEquals("Read markers sent: $history", listOf("1: seq $seq"), markers)
    }

    @Test fun openedAtAnOlderMessageItIsReadOnceTheNewestIsOnScreen() {
        show()
        open(at = "p20")
        waitFor("Review note 20")
        assertStaysUnread()
        note("scroll to latest")
        compose.onNodeWithContentDescription("Scroll to latest").performClick()
        waitFor("Review note 60")
        assertReadOnce()
    }

    /** The copy this launch kept ends before the message. The chat's next read is held until the screen has settled. */
    @Test fun aChatAlreadyReadOpensAtANewerMessageAndStaysUnread() {
        show()
        open()
        waitFor("Review note 60")
        assertReadOnce()
        compose.runOnIdle { nav.popBackStack() }
        waitFor("The Inbox")
        history.clear(); marked.set(0)
        total = 90
        held = CountDownLatch(1)
        val before = fullReads.get()
        open(at = "p62")
        compose.waitUntil(12_000) { fullReads.get() > before }
        compose.waitForIdle()
        held.countDown()
        assertStaysUnread()
        waitFor("Review note 62")
        note("scroll to latest")
        compose.onNodeWithContentDescription("Scroll to latest").performClick()
        waitFor("Review note 90")
        assertReadOnce(seq = 90)
    }

    @Test fun openedAsUsualItIsReadAtOnce() {
        show()
        open()
        waitFor("Review note 60")
        assertReadOnce()
    }

    @Test fun aMessageThatIsGoneDoesNotHoldTheRead() {
        show()
        open(at = "deleted")
        waitFor("Review note 60")
        assertReadOnce()
    }

    @Test fun aPageOpenedOverItKeepsItUnread() {
        show()
        open(at = "p20")
        waitFor("Review note 20")
        compose.runOnIdle { nav.navigate("task") }
        waitFor("A Task")
        compose.runOnIdle { nav.popBackStack() }
        waitFor("Review note 20")
        assertStaysUnread()
    }

    /**
     * A post arrives [frames] frames after the chat sets off for its older message, by the call a read of the chat
     * ends in. The clock is stepped by hand, so it lands on that frame every time.
     */
    private fun aPostArrivesOnTheWay(frames: Int) {
        show()
        compose.waitForIdle()
        val session = store.channelSession("chat-a")!!
        newer = true
        val read = kotlinx.coroutines.runBlocking {
            ai.nuphos.android.data.NuphosApi.conversationDetail(token, team.id, "chat-a", 200, runtimeState = false)
        }
        newer = false
        assertEquals(61, read.messages.size)
        val apply = session.javaClass.declaredMethods.single { it.name == "apply" && it.parameterTypes.size == 3 }.also { it.isAccessible = true }
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { ChannelPostJump.pending["chat-a"] = "p20"; nav.navigate("chat") }
        note("opened at p20")
        fun left() = compose.runOnUiThread { "chat-a" !in ChannelPostJump.pending && ChannelPostJump.isBehind("chat-a") }
        val end = System.nanoTime() + 20_000_000_000
        while (!left()) {
            assertTrue("It never set off: $history", System.nanoTime() < end)
            Thread.sleep(5)
            compose.mainClock.advanceTimeByFrame()
        }
        repeat(frames) { compose.mainClock.advanceTimeByFrame() }
        newer = true
        compose.runOnUiThread {
            note("post 61 arrives $frames frames on, at the message: ${ChannelPostJump.hasArrived("chat-a")}")
            apply.invoke(session, read, emptyList<Any>(), true)
        }
        compose.mainClock.autoAdvance = true
        assertStaysUnread()
        waitFor("Review note 20")
    }

    @Test fun aPostArrivingAsItSetsOffKeepsItUnread() = aPostArrivesOnTheWay(0)
    @Test fun aPostArrivingOneFrameOnKeepsItUnread() = aPostArrivesOnTheWay(1)
    @Test fun aPostArrivingTwoFramesOnKeepsItUnread() = aPostArrivesOnTheWay(2)
    @Test fun aPostArrivingFiveFramesOnKeepsItUnread() = aPostArrivesOnTheWay(5)

    @Test fun leftBeforeItLoadsItOpensAsUsualNextTime() {
        held = CountDownLatch(1)
        show()
        open(at = "p20")
        compose.waitUntil(12_000) { fullReads.get() >= 1 }
        compose.runOnIdle { nav.popBackStack() }
        waitFor("The Inbox")
        held.countDown()
        assertStaysUnread()
        open()
        waitFor("Review note 60")
        assertReadOnce()
    }
}
