package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** Synthetic chat only: swiping a post sideways replies to it, as iOS (TranscriptList.swift:515-547). Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class ChannelSwipeReplyFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-chats-swipe"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val listings = AtomicInteger()
    private val checks = AtomicInteger()
    @Volatile private var failFullReads = false
    @Volatile private var failChecks = false
    private val reads = CopyOnWriteArrayList<Int>()
    @Volatile private var messages = 1
    @Volatile private var running = false
    @Volatile private var answering = "chat-a"
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun detail(): String {
        val posts = (1..messages).joinToString(",") {
            """{"id":"p$it","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"agent-ops","displayName":"Release ops"},"sentAt":"2026-11-03T09:0$it:00Z","sourceSessionId":"agent-ops"},"parts":[{"type":"text","text":"Post $it"}]}"""
        }
        return """{"kind":"channel","title":"chat-a","transcriptUpdatedAt":"t$messages","messageCount":$messages,"activitySeq":$messages,"messages":[$posts]}"""
    }
    /** The agent is asked directly, so being past the first page of the agent list makes no difference. */
    private fun agent(): String {
        val run = if (running) ""","activeRun":{"streamId":"run-1"},"runtimeState":{"state":"active","schemaVersion":2,"phase":"working","channelIds":["$answering"]}""" else ""
        return """{"sessionId":"agent-ops","title":"Release ops","isOwner":true,"messages":[]$run}"""
    }

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("chats-swipe-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            var code = 200
            val body = when {
                path.endsWith("/agent/conversations/chat-a") -> {
                    reads += messages
                    if (failFullReads && request.url.queryParameter("tail") != "1") { code = 500; "{}" } else detail()
                }
                path.endsWith("/agent/conversations/agent-ops") -> { checks.incrementAndGet(); if (failChecks) { code = 500; "{}" } else agent() }
                path.endsWith("/agents") -> """{"agents":[{"sessionId":"agent-ops","title":"Release ops"}]}"""
                path.endsWith("/agent/conversations") -> { if (request.url.queryParameter("kind") == null) listings.incrementAndGet(); """{"conversations":[],"hasMore":false}""" }
                path.endsWith("/read") -> """{"activitySeq":1,"readSeq":1,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("chats_swipe_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.signOut()
            AiAccess.activate(token); AiAccess.grant(token)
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
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun render() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ChannelScreen("chat-a", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Post 1").fetchSemanticsNodes().isNotEmpty() }
    }
    private fun post() = compose.onNodeWithText("Post 1")
    private fun has(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
    private fun top(text: String) = compose.onNodeWithText(text).fetchSemanticsNode().boundsInRoot.top

    private fun replying() = compose.onAllNodesWithTag("channel-reply-chip").fetchSemanticsNodes().isNotEmpty()

    /** A sideways drag across the transcript at Post 1's height, from [fromDp] by [byDp]. */
    private fun swipe(fromDp: Float, byDp: Float, upDp: Float = 0f) {
        val list = compose.onNodeWithTag("channel-transcript").fetchSemanticsNode().boundsInRoot
        val y = compose.onNodeWithText("Post 1").fetchSemanticsNode().boundsInRoot.center.y - list.top
        compose.onNodeWithTag("channel-transcript").performTouchInput {
            val from = Offset(fromDp.dp.toPx(), y)
            swipe(from, from + Offset(byDp.dp.toPx(), -upDp.dp.toPx()), durationMillis = 400)
        }
        compose.waitForIdle()
    }

    @Test fun swipingAPostPastSixtyRepliesToIt() {
        render()
        assertFalse(replying())
        swipe(fromDp = 80f, byDp = 120f)
        compose.waitUntil(3_000) { replying() }
        compose.onNodeWithTag("channel-reply-chip-text", useUnmergedTree = true).assertTextEquals("Post 1")
        // The row springs back and the arrow goes away.
        compose.waitUntil(3_000) { compose.onAllNodesWithTag("channel-swipe-arrow", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
    }

    @Test fun aShortSwipeSpringsBackWithoutReplying() {
        render()
        swipe(fromDp = 80f, byDp = 40f)
        compose.waitUntil(3_000) { compose.onAllNodesWithTag("channel-swipe-arrow", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
        assertFalse(replying())
    }

    @Test fun aSwipeFromTheScreensEdgeIsLeftToTheBackGesture() {
        render()
        swipe(fromDp = 20f, byDp = 150f)
        assertFalse(replying())
    }

    @Test fun aMostlyVerticalDragScrollsInsteadOfReplying() {
        render()
        swipe(fromDp = 80f, byDp = 80f, upDp = 160f)
        assertFalse(replying())
    }

    @Test fun swipingTheOtherWayDoesNothing() {
        render()
        swipe(fromDp = 300f, byDp = -150f)
        assertFalse(replying())
    }
}
