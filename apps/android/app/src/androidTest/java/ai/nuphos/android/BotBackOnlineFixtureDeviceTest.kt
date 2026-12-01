package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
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
import java.io.File

/** Synthetic Bot chat only (#5423): its computer comes back online while the chat is open and nothing new is posted. */
@RunWith(AndroidJUnit4::class)
class BotBackOnlineFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-bot-back-online"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    @Volatile private var online = false
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val detail = """{"kind":"channel","title":"Release Lead","faces":[{"id":"bot-1","name":"Release Lead","agent":{"avatar":"05"}}],"transcriptUpdatedAt":"t1","messageCount":1,"messages":[""" +
        """{"id":"p1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"me","displayName":"Jordan Lee"},"sentAt":"2026-11-03T09:01:00Z"},"parts":[{"type":"text","text":"Post 1"}]}]}"""
    private fun agents(): String {
        val presence = if (online) """{"state":"online"}""" else """{"state":"offline","reason":"computer_offline"}"""
        return """{"agents":[{"sessionId":"bot-1","title":"Release Lead","ownerId":"me","avatar":"05","presence":$presence}]}"""
    }

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot-back-online-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/chat-a") -> detail
                path.endsWith("/agents") -> agents()
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot_back_online_fixture_$name", mode)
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

    private fun strip() = compose.onAllNodesWithTag("offline-strip").fetchSemanticsNodes().isNotEmpty()

    @Test fun theOfflineStripClearsOnceTheComputerIsBackWithoutANewPost() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ChannelScreen("chat-a", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        compose.waitUntil(12_000) { strip() }
        capture("1-offline")
        // The computer is back; the server's agents list says so. Nothing is posted.
        online = true
        compose.waitUntil(12_000) { !strip() }
        capture("2-back-online-no-post")
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val directory = File(inst.targetContext.applicationContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "bot-back-online-$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
