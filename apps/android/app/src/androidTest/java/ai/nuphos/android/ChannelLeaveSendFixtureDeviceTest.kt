package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.ComposerSubmission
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
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Synthetic Bot chat only: a post still on its way when its chat is left is neither cancelled nor lost. Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class ChannelLeaveSendFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-leave-send"
    // A team of its own per test, so no saved draft carries over.
    private val team = Team(java.util.UUID.randomUUID().toString().replace("-", "").take(24), "Fixture A")
    private val posts = CopyOnWriteArrayList<String>()
    @Volatile private var online = false
    private val uploadStarted = CountDownLatch(1)
    private val answerUpload = CountDownLatch(1)
    private val shown = mutableStateOf(true)
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private var savedInterval = 0L
    private var savedChecks = 0
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val detail = """{"kind":"channel","title":"Release Lead","faces":[{"id":"bot-1","name":"Release Lead","agent":{"avatar":"05"}}],"transcriptUpdatedAt":"t1","messageCount":1,"activitySeq":1,"messages":[{"id":"p1","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"bot-1","displayName":"Release Lead"},"sentAt":"2026-11-03T09:01:00Z"},"parts":[{"type":"text","text":"Ready when you are."}]}]}"""

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("leave-send-fixture", mode)
        }
        savedInterval = ChannelSession.wakeCheckMs; savedChecks = ChannelSession.wakeChecks
        ChannelSession.wakeCheckMs = 200L; ChannelSession.wakeChecks = 100
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/file-transfers") -> {
                    uploadStarted.countDown()
                    answerUpload.await(20, TimeUnit.SECONDS)
                    // Answered, but with nothing to upload to: the post goes on and then fails, with no storage to reach.
                    "{}"
                }
                path.endsWith("/agent-runtimes/local_rt/status") -> """{"online":$online}"""
                path.endsWith("/channel-messages") && request.method == "POST" -> { posts += path; "{}" }
                path.endsWith("/agent/conversations/chat-a") -> detail
                path.endsWith("/agent/conversations/bot-1") ->
                    """{"sessionId":"bot-1","title":"Release Lead","isOwner":true,"agentRuntime":"claude-code","runtimeId":"local_rt","messages":[]}"""
                path.endsWith("/agents") -> {
                    val presence = if (online) """{"state":"online"}""" else """{"state":"offline","reason":"computer_offline"}"""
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
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("leave_send_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.restore()
        }
        var ready = false
        repeat(100) { if (!ready) { inst.waitForIdleSync(); inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(auth.user!!.id) }
        inst.runOnMainSync {
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        answerUpload.countDown()
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        ChannelSession.wakeCheckMs = savedInterval; ChannelSession.wakeChecks = savedChecks
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun render() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    if (shown.value) ChannelScreen("chat-a", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        compose.waitUntil(10_000) { has("Ready when you are.") }
    }
    private fun has(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
    private fun leave() {
        compose.runOnIdle { shown.value = false }
        compose.waitUntil(5_000) { !has("Ready when you are.") }
    }
    private fun comeBack() {
        compose.runOnIdle { shown.value = true }
        compose.waitUntil(10_000) { has("Ready when you are.") }
    }

    @Test fun aPostWaitingForItsComputerStillGoesOutAfterTheChatIsLeft() {
        render()
        compose.waitUntil(10_000) { has("Paused") }
        compose.onNode(hasSetTextAction()).performTextInput("Ship the release notes")
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-wake").fetchSemanticsNodes().isNotEmpty() }
        leave()
        online = true
        compose.waitUntil(10_000) { posts.isNotEmpty() }
        assertEquals(1, posts.size)
    }

    @Test fun anUploadStillRunningWhenTheChatIsLeftIsNotDropped() {
        online = true
        // Put in the composer the way a post that failed comes back, so no file picker is involved.
        inst.runOnMainSync {
            store.channelSession("chat-a")!!.unsent = ComposerSubmission("Here is the log",
                listOf(ComposerAttachment(name = "build.log", kind = ComposerAttachment.Kind.File("synthetic".toByteArray(), "text/plain"))))
        }
        render()
        compose.waitUntil(10_000) { has("LOG") }
        compose.onNodeWithContentDescription("Send").performClick()
        // The composer has handed the post over and is empty before the chat is left.
        compose.waitUntil(10_000) {
            uploadStarted.count == 0L && compose.onAllNodesWithContentDescription("Remove").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodes(hasSetTextAction() and hasText("Here is the log", substring = true)).fetchSemanticsNodes().isEmpty()
        }
        leave()
        answerUpload.countDown()
        comeBack()
        compose.waitUntil(10_000) { has("Here is the log") && has("LOG") }
        compose.onNode(hasSetTextAction()).assertTextContains("Here is the log")
        assertTrue(posts.isEmpty())
    }
}
