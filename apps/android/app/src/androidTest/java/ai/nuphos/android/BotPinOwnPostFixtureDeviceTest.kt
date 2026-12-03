package ai.nuphos.android

import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chats.ChatsPage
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

/**
 * A pinned Bot or chat whose newest post is the viewer's own must not say that post on
 * its face (the iOS bug of #5789, Desktop's #5781). Synthetic HTTP only, fictional words.
 */
@RunWith(AndroidJUnit4::class)
class BotPinOwnPostFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val token = "synthetic-pin-own-post"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture")
    private lateinit var store: AgentStore
    private val originals = mutableMapOf<String, OkHttpClient>()
    private var savedAccess: Any? = null
    private val own = listOf("Use the Tokyo region for the staging deploy.", "Ship the v2.4 notes after lunch.")
    private val theirs = "Prices updated on all three plans."
    private val entries = listOf("desk" to "Release Desk", "atlas" to "Atlas", "scout" to "Scout")
        .joinToString(",", "[", "]") { (id, label) -> """{"label":"$label","href":"/teams/${team.id}/agent/$id"}""" }
    private val bots = """{"conversations":[{"sessionId":"desk","title":"Release Desk","avatar":"02-leonardo","isOwner":true,
        "lastActiveAt":"2026-11-19T12:00:00Z","lastMessage":{"text":"${own[0]}","mine":true},
        "inputRequests":[{"id":"q1","question":"Which region should the staging deploy use?"}]}],"hasMore":false}"""
    private val chats = """{"conversations":[
        {"sessionId":"atlas","title":"Atlas","kind":"channel","lastActiveAt":"2026-11-19T11:00:00Z","lastMessage":{"text":"${own[1]}","mine":true},"activitySeq":2,"readSeq":1,"unread":true},
        {"sessionId":"scout","title":"Scout","kind":"channel","lastActiveAt":"2026-11-19T10:00:00Z","lastMessage":{"text":"$theirs"},"activitySeq":2,"readSeq":1,"unread":true}],"hasMore":false}"""

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        val context = object : ContextWrapper(app) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("pin-own-post-fixture", mode)
        }
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/favorites") -> """{"entries":$entries,"revision":1}"""
                path.endsWith("/agent-runtimes") -> """{"runtimes":[{"id":"r1","provider":"codex","label":"Fixture","status":"active","kind":"managed"}]}"""
                path == "/agent/conversations" && request.url.queryParameter("bots") == "true" -> bots
                path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" && request.url.queryParameter("scope") == "mine" -> chats
                path == "/agent/conversations" -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
        }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            savedAccess = access().value
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
        compose.setContent {
            NuphosTheme { CompositionLocalProvider(LocalAgentStore provides store) {
                val nav = rememberNavController()
                NavHost(nav, startDestination = "list") { composable("list") { ChatsPage(nav) } }
            } }
        }
        for (id in listOf("desk", "atlas", "scout"))
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("pinned-bot:$id").fetchSemanticsNodes().isNotEmpty() }
    }

    @After fun after() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            access().value = savedAccess
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val instrument = InstrumentationRegistry.getInstrumentation()
        instrument.waitForIdleSync()
        val image = instrument.uiAutomation.takeScreenshot() ?: error("No screenshot")
        val dir = java.io.File(instrument.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        java.io.File(dir, "pin-own-post-$name.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }

    private fun onShelf(text: String) = compose.onAllNodes(
        hasText(text, substring = true) and hasAnyAncestor(hasTestTag("pinned-bots-shelf")), useUnmergedTree = true)
        .fetchSemanticsNodes().size

    @Test fun aPinNeverSaysTheViewersOwnPost() {
        shot("01-shelf")
        // Each face still marks why it wants the viewer: a question, then an unread reply.
        compose.onNodeWithTag("pin-status:desk", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("pin-status:atlas", useUnmergedTree = true).assertExists()
        for (text in own) assertEquals("Own post on the shelf: $text", 0, onShelf(text))
        assertEquals("Another sender's post on the shelf", 0, onShelf(theirs))
    }
}
