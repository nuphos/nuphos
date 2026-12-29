package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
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
 * #5221 step 3, synthetic chat only: after a relaunch a chat opens on what it showed last time, with
 * nothing to wait for, and the read it starts replaces that in place. Never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class ChatLaunchCacheFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-chat-launch-cache"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    /** The server's read waits here, so the test sees what shows before it lands. */
    private val held = CountDownLatch(1)
    private val fullReads = AtomicInteger()
    private lateinit var chats: LaunchChats
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun post(id: String, text: String, at: String) =
        """{"id":"$id","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"diana","displayName":"Diana Prince"},"sentAt":"2026-11-03T09:$at:00Z"},"parts":[{"type":"text","text":"$text"}]}"""
    private fun detail(posts: List<String>) =
        """{"kind":"channel","title":"chat-a","transcriptUpdatedAt":"t${posts.size}","messageCount":${posts.size},"activitySeq":${posts.size},"readSeq":${posts.size},"messages":[${posts.joinToString(",")}]}"""
    private val kept = listOf(post("p1", "Kept post", "01"))
    private val fresh = kept + post("p2", "Fresh post", "02")

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("chat-launch-cache-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/chat-a") -> {
                    if (request.url.queryParameter("tail") != "1") { fullReads.incrementAndGet(); held.await(20, TimeUnit.SECONDS) }
                    detail(fresh)
                }
                path.endsWith("/agent/conversations/chat-a/agents") -> """{"agents":[{"sessionId":"agent-ops","title":"Release ops"}]}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        // What an earlier launch read of this chat.
        chats = LaunchChats.cache(target)
        chats.settle(token, setOf(team.id))
        chats.keep(token, team.id, "chat-a", Http.json.decodeFromString(AgentConversationDetail.serializer(), detail(kept)))
        chats.keep(token, team.id, "chat-a", listOf(ChannelAgent("agent-ops", "Release ops")))
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("chat_launch_cache_fixture_$name", mode)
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
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        if (::chats.isInitialized) chats.forget(token)
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    @Test fun aChatOpensOnItsLastReadThenTheReadReplacesIt() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ChannelScreen("chat-a", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        // The server has not answered yet: the kept post shows anyway.
        compose.waitUntil(12_000) { fullReads.get() >= 1 }
        compose.onNodeWithText("Kept post").assertIsDisplayed()
        assertTrue("The new post came before the server answered",
            compose.onAllNodesWithText("Fresh post").fetchSemanticsNodes().isEmpty())

        held.countDown()
        compose.waitUntil(12_000) { compose.onAllNodesWithText("Fresh post").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Kept post").assertIsDisplayed()
        compose.waitUntil(5_000) { chats.detail(token, "chat-a")?.messages?.size == 2 }
        assertNull("Another account must not open on this read", chats.detail("synthetic-other-account", "chat-a"))
    }
}
