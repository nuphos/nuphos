package ai.nuphos.android

import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.BotShareShortcuts
import ai.nuphos.android.session.ComposerDrafts
import ai.nuphos.android.session.ConversationLink
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.chat.NewTaskSheet
import ai.nuphos.android.ui.chat.SendRequest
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
 * offers them, and the chosen Bot's 1:1 chat opens with the shared words in its composer. The share
 * sheet suggests a Bot only while it is listed and the viewer is signed in.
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
    private val shortcutScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main)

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
        shortcutScope.cancel()
        BotShareShortcuts.forgetAll(app)
        app.incomingShares.cancel()
        auth?.composerDrafts?.clear()
        auth?.let { (AuthSession::class.java.getDeclaredField("scope").also { f -> f.isAccessible = true }
            .get(it) as kotlinx.coroutines.CoroutineScope).cancel() }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            access().value = savedAccess
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun signIn(chatDraft: String? = null): AuthSession {
        val auth = AuthSession(app, app.tokenStore).also { auth = it }
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        @Suppress("UNCHECKED_CAST") (AuthSession::class.java.getDeclaredField("state\$delegate")
            .also { it.isAccessible = true }.get(auth) as MutableState<Any>).value = AuthSession.State.SignedIn(NuphosUser.preview)
        // Drafts persist in the app's own preferences: start every test without the last one's.
        auth.composerDrafts.onIdentity(NuphosUser.preview.id)
        auth.composerDrafts.clear()
        chatDraft?.let { auth.composerDrafts.bind(NuphosUser.preview.id, team.id, ComposerDrafts.Destination.Chat("chat-scout"))!!.write(it) }
        return auth
    }

    /** A system share of [text], waiting for New task as MainActivity leaves one. */
    private fun pendingShare(text: String) {
        kotlinx.coroutines.runBlocking {
            app.incomingShares.identityReset()
            app.incomingShares.bindAccount(NuphosUser.preview.id)
            app.incomingShares.cancel()
            app.incomingShares.awaitIdle()
            val id = requireNotNull(app.incomingShares.begin(NuphosUser.preview.id))
            app.incomingShares.loaded(id, text, emptyList())
            assertTrue(app.incomingShares.choose(id, ComposerDrafts.Key(NuphosUser.preview.id, team.id, ComposerDrafts.Destination.NewChat)))
        }
        compose.waitUntil(8_000) { app.incomingShares.state.value?.destination != null }
    }

    private fun render(share: String?, dark: Boolean = false, chatDraft: String? = null) {
        val auth = signIn(chatDraft)
        share?.let(::pendingShare)
        compose.setContent {
            NuphosTheme(darkTheme = dark) { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                val nav = rememberNavController()
                NavHost(nav, startDestination = "home") {
                    composable("home") { NewTaskSheet(nav) {} }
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
        render(share = SHARED, dark = dark, chatDraft = chatDraft)
        // The share lands in New task first, as it does from the system share sheet.
        compose.waitUntil(8_000) { app.incomingShares.state.value == null &&
            compose.onAllNodes(hasSetTextAction() and hasText(SHARED)).fetchSemanticsNodes().isNotEmpty() }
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
        render(share = null)
        compose.onNodeWithTag("new-task-bots").assertDoesNotExist()
        compose.onNodeWithTag("new-task-cancel").assertIsDisplayed()
    }

    /** A hand-off the composer does not complete ends in `refused`, which is what frees the sheet's Bots menu. */
    @Test fun aRefusedHandOffIsResolvedAndKeepsTheWords() {
        val auth = signIn()
        var request by mutableStateOf<SendRequest?>(null)
        var refused = 0
        val offered = mutableListOf<String>()
        compose.setContent {
            NuphosTheme { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                Column {
                    Button(onClick = {}, enabled = request == null, modifier = Modifier.testTag("bots")) { Text("Bots") }
                    ChatComposer(isStreaming = false, onSend = { false }, canSubmit = false, sendRequest = request)
                }
            } }
        }
        compose.onNode(hasSetTextAction()).performTextInput(SHARED)
        compose.runOnIdle {
            lateinit var refusing: SendRequest
            refusing = SendRequest(refused = { refused++; if (request === refusing) request = null }) { offered += it.text; false }
            request = refusing
        }
        compose.waitUntil(8_000) { refused == 1 }
        compose.onNodeWithTag("bots").assertIsEnabled()
        compose.onNode(hasSetTextAction() and hasText(SHARED)).assertExists()
        assertEquals(listOf(SHARED), offered)
        // Accepted: nothing to resolve, and the words have moved on.
        compose.runOnIdle {
            lateinit var accepting: SendRequest
            accepting = SendRequest(refused = { refused++ }) { offered += it.text; request = null; true }
            request = accepting
        }
        compose.waitUntil(8_000) { offered.size == 2 && compose.onAllNodes(hasSetTextAction() and hasText(SHARED)).fetchSemanticsNodes().isEmpty() }
        compose.runOnIdle { assertEquals(1, refused) }
        assertEquals(emptyList<String>(), writes.toList())
    }

    private fun botShortcuts() = ShortcutManagerCompat.getShortcuts(app,
        ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED)
        .map { it.id }.filter { BotShareShortcuts.botId(it) != null }.sorted()

    private fun push(vararg botIds: String) {
        val scout = store.bots.first { it.sessionId == "bot-scout" }
        compose.runOnIdle { botIds.forEach { BotShareShortcuts.push(app, scout.copy(sessionId = it), team.id, "chat-$it", shortcutScope) { true } } }
        compose.waitUntil(8_000) { botShortcuts() == botIds.map(BotShareShortcuts::id).sorted() }
    }

    @Test fun signingOutForgetsEveryBotShortcut() {
        render(share = null)
        push("bot-scout", "bot-ledger")
        // The application's own identity-reset hook, as sign-out runs it.
        compose.runOnIdle { app.authSession.onIdentityReset() }
        assertEquals(emptyList<String>(), botShortcuts())
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
    }

    @Test fun aBotsListingForgetsBotsItNoLongerHas() {
        render(share = null)
        // An archived Bot, or one from another team: not in this workspace's listing.
        push("bot-scout", "bot-gone")
        compose.runOnIdle { store.refresh() }
        compose.waitUntil(8_000) { botShortcuts() == listOf(BotShareShortcuts.id("bot-scout")) }
        BotShareShortcuts.reconcile(app, emptySet())
        assertEquals(emptyList<String>(), botShortcuts())
    }

    @Test fun aBotsShortcutOpensItsChatOnASelfHostedServer() {
        render(share = null)
        BackendOrigin.select("https://nuphos.example.test:8443")
        try {
            push("bot-scout")
            val shortcut = ShortcutManagerCompat.getShortcuts(app, ShortcutManagerCompat.FLAG_MATCH_DYNAMIC)
                .first { it.id == BotShareShortcuts.id("bot-scout") }
            assertEquals(ConversationLink(team.id, "chat-bot-scout"), ConversationLink.parseIncoming(shortcut.intent.data.toString()))
        } finally { BackendOrigin.select(BackendOrigin.DEFAULT) }
    }

    private companion object {
        const val SHARED = "Synthetic shared note https://example.com/share-fixture"
    }
}
