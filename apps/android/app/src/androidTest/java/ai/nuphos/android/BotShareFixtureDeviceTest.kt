package ai.nuphos.android

import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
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
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ComposerDrafts
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.NewTaskSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.cancel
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

/**
 * A share can go to one of the viewer's Bots instead of a new task (#5751): the New task sheet
 * offers them, and the chosen Bot's 1:1 chat opens with the shared words in its composer.
 * HTTP is synthetic and socket-free; nothing is posted.
 */
@RunWith(AndroidJUnit4::class)
class BotShareFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val token = "synthetic-bot-share"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val writes = CopyOnWriteArrayList<String>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private lateinit var store: AgentStore
    private var auth: AuthSession? = null
    private var savedAccess: Any? = null
    private val app get() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val bots = """{"sessionId":"bot-scout","title":"Scout","avatar":"05-rembrandt","agentRuntime":"codex","lastActiveAt":"2026-11-03T12:00:00Z"},""" +
        """{"sessionId":"bot-ledger","title":"Ledger","avatar":"07-ada","agentRuntime":"claude","lastActiveAt":"2026-11-03T11:00:00Z"}"""
    private val scoutChat = """{"sessionId":"chat-scout","title":"Scout","kind":"channel","lastActiveAt":"2026-11-03T12:30:00Z",""" +
        """"faces":[{"id":"bot-scout","name":"Scout","agent":{"avatar":"05-rembrandt"}}]}"""

    @Before fun before() {
        val target = InstrumentationRegistry.getInstrumentation().targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot-share-fixture", mode)
        }
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            if (request.method != "GET") writes += "${request.method} $path"
            val body = when {
                path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" ->
                    if (request.url.queryParameter("scope") == "mine") """{"conversations":[$scoutChat],"hasMore":false}"""
                    else """{"conversations":[],"hasMore":false}"""
                path == "/agent/conversations" && request.url.queryParameter("bots") == "true" -> """{"conversations":[$bots],"hasMore":false}"""
                path == "/agent/conversations" -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agent-runtimes") -> """{"runtimes":[]}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, client)
        }
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            savedAccess = access().value
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        auth?.composerDrafts?.clear()
        auth?.let { (AuthSession::class.java.getDeclaredField("scope").also { f -> f.isAccessible = true }
            .get(it) as kotlinx.coroutines.CoroutineScope).cancel() }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            access().value = savedAccess
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun render(forShare: Boolean, dark: Boolean = false, chatDraft: String? = null) {
        val auth = AuthSession(app, app.tokenStore).also { auth = it }
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        @Suppress("UNCHECKED_CAST") (AuthSession::class.java.getDeclaredField("state\$delegate")
            .also { it.isAccessible = true }.get(auth) as MutableState<Any>).value = AuthSession.State.SignedIn(NuphosUser.preview)
        // Drafts persist in the app's own preferences: start every test without the last one's.
        auth.composerDrafts.onIdentity(NuphosUser.preview.id)
        auth.composerDrafts.clear()
        chatDraft?.let { auth.composerDrafts.bind(NuphosUser.preview.id, team.id, ComposerDrafts.Destination.Chat("chat-scout"))!!.write(it) }
        compose.setContent {
            NuphosTheme(darkTheme = dark) { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                val nav = rememberNavController()
                NavHost(nav, startDestination = "home") {
                    composable("home") { NewTaskSheet(nav, forShare = forShare) {} }
                    composable("channel/{id}") { entry ->
                        val id = entry.arguments?.getString("id").orEmpty()
                        Text("Opened $id")
                        ai.nuphos.android.ui.chats.ChannelScreen(id, onBack = { nav.popBackStack() }, onLink = {})
                    }
                }
            } }
        }
        compose.runOnIdle { store.refresh() }
        compose.waitUntil(8_000) { store.channelsLoaded && store.bots.isNotEmpty() }
    }

    private fun shot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureSynthetic") != "true") return
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.waitForIdleSync()
        Thread.sleep(400) // The sheet and menu are their own windows: capture the screen, not the root.
        val image = instrumentation.uiAutomation.takeScreenshot() ?: error("No synthetic screenshot")
        val directory = java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "bot-share").apply { mkdirs() }
        java.io.File(directory, "$name.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }

    private fun shareToScout(dark: Boolean, chatDraft: String? = null, expected: String = SHARED, shotName: String? = null) {
        render(forShare = true, dark = dark, chatDraft = chatDraft)
        compose.onNode(hasSetTextAction()).performTextReplacement(SHARED)
        compose.onNodeWithTag("new-task-bots").assertIsEnabled().performClick()
        compose.onNodeWithText("Scout").assertIsDisplayed()
        compose.onNodeWithText("Ledger").assertIsDisplayed()
        if (shotName == null) shot(if (dark) "02-bots-menu-dark" else "01-bots-menu-light")
        compose.onNodeWithTag("new-task-bot-bot-scout").performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Opened chat-scout").fetchSemanticsNodes().isNotEmpty() }
        // The chat's composer takes the share in, above anything already typed there, as on iOS.
        compose.waitUntil(8_000) { store.channelSession("chat-scout")?.let { it.shared == null && it.unsent == null } == true &&
            compose.onAllNodes(hasSetTextAction() and hasText(expected)).fetchSemanticsNodes().isNotEmpty() }
        val retained = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.composer_rejected_retained)
        compose.onNodeWithText(retained).assertDoesNotExist()
        shot(shotName ?: if (dark) "04-bot-chat-prefilled-dark" else "03-bot-chat-prefilled-light")
        assertEquals("The Bot's existing 1:1 chat opens; nothing is created or posted", emptyList<String>(), writes.toList())
    }

    @Test fun aShareGoesToTheChosenBotsChatWithItsWords() = shareToScout(dark = false)

    @Test fun aShareGoesToTheChosenBotsChatInDarkTheme() = shareToScout(dark = true)

    @Test fun aShareGoesAboveADraftAlreadyInTheBotsChat() =
        shareToScout(dark = false, chatDraft = "Earlier draft", expected = "$SHARED\n\nEarlier draft", shotName = "05-bot-chat-with-draft-light")

    @Test fun aShareGoesAboveADraftAlreadyInTheBotsChatInDarkTheme() =
        shareToScout(dark = true, chatDraft = "Earlier draft", expected = "$SHARED\n\nEarlier draft", shotName = "06-bot-chat-with-draft-dark")

    @Test fun aNewTaskWithoutAShareOffersNoBots() {
        render(forShare = false)
        compose.onNodeWithTag("new-task-bots").assertDoesNotExist()
        compose.onNodeWithTag("new-task-cancel").assertIsDisplayed()
    }

    private companion object {
        const val SHARED = "Synthetic shared note https://example.com/share-fixture"
    }
}
