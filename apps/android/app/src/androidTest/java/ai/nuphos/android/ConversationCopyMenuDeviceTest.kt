package ai.nuphos.android

import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.ConversationActions
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.FixMethodOrder
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters

/** The Task menu's Copy items, as iOS and Desktop offer them on every chat but a new one. Synthetic data, no network. */
// Screenshots first: a copy raises the system clipboard preview, which would cover later captures.
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
@RunWith(AndroidJUnit4::class)
class ConversationCopyMenuDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val token = "synthetic-copy-menu"
    private val team = "507f1f77bcf86cd799439011"
    private val originals = mutableMapOf<String, OkHttpClient>()
    private var savedAccess: Any? = null
    private lateinit var session: ChatSession
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, value: Any?) {
        val field = target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }
        (field.get(target) as MutableState<Any?>).value = value
    }

    @Before fun blockNetwork() {
        compose.runOnIdle { savedAccess = accessState().value; AiAccess.activate(token); AiAccess.grant(token) }
        val blocked = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(503).message("fixture")
                .body("""{"error":{"message":"Fixture network unavailable"}}""".toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, blocked)
        }
    }
    @After fun restoreNetwork() {
        compose.runOnIdle {
            compose.activity.setContent { }
            accessState().value = savedAccess
            if (::session.isInitialized) (ChatSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(session) as CoroutineScope).cancel()
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun render(sessionId: String, bot: Boolean, messages: Boolean = true) {
        compose.runOnIdle {
            val store = AgentStore(token, compose.activity)
            session = ChatSession(token, team, sessionId)
            state(store, "selectedTeam", Team(team, "Synthetic team"))
            state(session, "loaded", true)
            if (messages) state(session, "messages", listOf(ChatMessage(id = "synthetic", role = ChatMessage.Role.Assistant, parts = listOf(ChatPart.Text(text = "Here is the release checklist you asked for.")))))
            // Not shareable, so Share is hidden and the Copy items are the only way to the link.
            val detail = AgentConversationDetail(isOwner = true, canManage = true, shareable = false, title = if (bot) "Release Bot" else "Plan the release")
            ChatSession::class.java.getDeclaredMethod("refreshMetadata", AgentConversationDetail::class.java, Double::class.javaPrimitiveType, Long::class.javaPrimitiveType)
                .also { it.isAccessible = true }.invoke(session, detail, 0.0, 0L)
            state(session, "isBot", bot)
            state(session, "shareable", false)
            @Suppress("UNCHECKED_CAST")
            val sessions = AgentStore::class.java.getDeclaredField("sessions").also { it.isAccessible = true }.get(store) as MutableMap<Any, ChatSession>
            val key = Class.forName("ai.nuphos.android.session.AgentStore\$SessionKey").getDeclaredConstructor(String::class.java, String::class.java)
                .also { it.isAccessible = true }.newInstance(team, sessionId)
            sessions[key] = session
            val app = compose.activity.application as NuphosApplication
            val auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            state(auth, "state", AuthSession.State.SignedIn(NuphosUser("copy-fixture", "copy@example.test", "Copy fixture")))
            compose.activity.setContent {
                NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        ConversationScreen(sessionId, false, {}, rememberNavController())
                    }
                }
            }
        }
        compose.onNodeWithContentDescription("Task actions").performClick()
    }
    private fun clipboard() = compose.runOnIdle {
        (compose.activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.getItemAt(0)?.text?.toString()
    }
    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(350)
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        val file = java.io.File(compose.activity.getExternalFilesDir(null), "copy-menu-$name.png")
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun aMenuShowsCopyItemsOnATask() {
        render("synthetic-task", bot = false)
        compose.onAllNodesWithText("Add people").assertCountEquals(0)
        compose.onNodeWithText("Copy link").assertIsDisplayed()
        compose.onNodeWithText("Copy task ID").assertIsDisplayed()
        compose.onNodeWithText("Copy Bot ID").assertDoesNotExist()
        shot("task")
    }

    @Test fun bMenuShowsCopyBotIdOnABot() {
        render("synthetic-bot", bot = true)
        compose.onNodeWithText("Copy link").assertIsDisplayed()
        compose.onNodeWithText("Copy Bot ID").assertIsDisplayed()
        compose.onNodeWithText("Copy task ID").assertDoesNotExist()
        shot("bot")
    }

    @Test fun cTaskCopiesItsLinkAndTaskId() {
        render("synthetic-task", bot = false)
        compose.onNodeWithText("Copy link").performClick()
        assertEquals(ConversationActions.shareUrl(team, "synthetic-task"), clipboard())
        compose.onNodeWithContentDescription("Task actions").performClick()
        compose.onNodeWithText("Copy task ID").performClick()
        assertEquals("synthetic-task", clipboard())
    }

    @Test fun dBotCopiesItsBotId() {
        render("synthetic-bot", bot = true)
        compose.onNodeWithText("Copy Bot ID").performClick()
        assertEquals("synthetic-bot", clipboard())
    }

    @Test fun eNewChatHasNoCopyItems() {
        render("synthetic-new", bot = false, messages = false)
        compose.onNodeWithText("Copy link").assertDoesNotExist()
        compose.onNodeWithText("Copy task ID").assertDoesNotExist()
    }
}
