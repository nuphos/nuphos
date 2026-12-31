package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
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
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * #5471: a finished message in a Task has no reaction row until someone reacts; a long press offers
 * Add reaction instead. Synthetic data only; `-e darkTheme true` captures the dark theme.
 */
@RunWith(AndroidJUnit4::class)
class TaskReactionMenuFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val token = "synthetic-task-reactions"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private var readOnly = false
    private val sent = mutableListOf<String>()
    private val question = "Is the release notes draft ready?"
    private val answer = "Yes. The draft lists the three fixes and the new export option."
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun conversation(readOnly: Boolean) = """{"sessionId":"task-react","title":"Release notes","isOwner":${!readOnly},"canManage":${!readOnly},
        "readOnly":$readOnly,"agentRuntime":"openab","messages":[
        {"id":"u1","role":"user","parts":[{"type":"text","text":"$question"}]},
        {"id":"a1","role":"assistant","parts":[{"type":"text","text":"$answer","state":"done"}]}]}"""

    // The picker's recents live in the app's own settings; another test's pick must not show here twice.
    private var savedRecents: String? = null
    private fun recents() = inst.targetContext.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)

    @Before fun before() {
        val target = inst.targetContext
        savedRecents = recents().getString("reactions.recent", null)
        recents().edit().remove("reactions.recent").commit()
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("task-reactions-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.contains("/reactions/") -> { synchronized(sent) { sent += "${request.method} ${path.substringAfterLast("/messages/")}" }; "{}" }
                path.endsWith("/agent/conversations/task-react") -> conversation(readOnly)
                path.endsWith("/agent/conversations/task-react/queue") -> """{"messages":[]}"""
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agents") -> """{"agents":[]}"""
                path.endsWith("/agent/triggers") -> "[]"
                path.endsWith("/resources") -> """{"resources":[]}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("task_reactions_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync { savedAccess = access().value; auth = AuthSession(app, tokens); auth.restore() }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync { store = AgentStore(token, context); store.acceptMemberships(listOf(team), team.id) }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        recents().edit().apply { savedRecents?.let { putString("reactions.recent", it) } ?: remove("reactions.recent") }.commit()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun open() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ConversationScreen("task-react", fresh = false, onBack = {}, nav = rememberNavController())
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText(answer).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun aLongPressOnAFinishedReplyAddsAReaction() {
        open()
        // No reactions yet: no row and no add button under either message.
        compose.onAllNodesWithTag("reaction-add", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithTag("reaction-chip:🚀", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText(answer).performTouchInput { longClick() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("message-add-reaction").fetchSemanticsNodes().isNotEmpty() }
        // A reply's menu now offers Copy and Select Text alongside Add reaction (#6603).
        compose.onNodeWithTag("message-copy-text").assertIsDisplayed()
        compose.onNodeWithTag("message-select-text").assertIsDisplayed()
        capture("task-reaction-menu")
        compose.onNodeWithTag("message-add-reaction").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("reaction-grid").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("reaction-search").performTextInput("rocket")
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("emoji:🚀", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("emoji:🚀", useUnmergedTree = true).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("reaction-chip:🚀", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("reaction-chip:🚀", useUnmergedTree = true).assertContentDescriptionEquals("You reacted with 🚀").assertIsSelected()
        // Once a row shows, it carries the add button too.
        compose.onAllNodesWithTag("reaction-add", useUnmergedTree = true).assertCountEquals(1)
        compose.waitUntil(5_000) { synchronized(sent) { sent.isNotEmpty() } }
        assertEquals(listOf("PUT a1/reactions/🚀"), synchronized(sent) { sent.map { java.net.URLDecoder.decode(it, "UTF-8") } })
        capture("task-reaction-added")
    }

    @Test fun aLongPressOnTheViewersOwnMessageOffersAReactionToo() {
        open()
        compose.onNodeWithText(question).performTouchInput { longClick() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("message-add-reaction").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("message-select-text").assertIsDisplayed()
    }

    @Test fun selectTextFromTheMenuMakesTheViewersMessageSelectable() {
        open()
        // Until Select Text is chosen the message is not selectable: a long press opens the menu.
        compose.onAllNodesWithTag("user-selectable", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText(question).performTouchInput { longClick() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("message-select-text").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("message-add-reaction").assertIsDisplayed()
        capture("task-message-menu")
        compose.onNodeWithTag("message-select-text").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("user-selectable", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        // While selecting, a long press picks words and opens no menu.
        compose.onNodeWithText(question).performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onAllNodesWithTag("message-add-reaction").assertCountEquals(0)
        capture("task-select-text")
        // A quick tap on the message ends selecting.
        compose.onNodeWithText(question).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("user-selectable", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
    }

    @Test fun assistantReplyOffersCopyAndSelectTextFromMenu() {
        open()
        compose.onAllNodesWithTag("assistant-selectable", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText(answer).performTouchInput { longClick() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("message-copy-text").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("message-copy-text").performClick()
        compose.runOnIdle {
            val clipboard = inst.targetContext.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            assertEquals(answer, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        }
        compose.onNodeWithText(answer).performTouchInput { longClick() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("message-select-text").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("message-select-text").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("assistant-selectable", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(answer).performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onAllNodesWithTag("message-add-reaction").assertCountEquals(0)
        compose.onNodeWithText(answer).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("assistant-selectable", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
    }

    @Test fun aReadOnlyViewerIsNotOffered() {
        readOnly = true
        open()
        assertTrue(compose.onAllNodesWithTag("message-actions:u1").fetchSemanticsNodes().isEmpty())
        // Without the menu the viewer's message stays selectable by a long press, as before.
        compose.onAllNodesWithTag("user-selectable", useUnmergedTree = true).assertCountEquals(1)
        // A finished reply can still be read aloud (#6007), so its menu offers only that.
        compose.onNodeWithText(answer).performTouchInput { longClick() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("message-read-aloud").fetchSemanticsNodes().isNotEmpty() }
        assertFalse(compose.onAllNodesWithTag("message-add-reaction").fetchSemanticsNodes().isNotEmpty())
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
