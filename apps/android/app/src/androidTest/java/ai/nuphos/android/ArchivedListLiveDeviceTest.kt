package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.agent.AgentPage
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Archived sheet against a real backend: `scripts/e2e/android-archived-stack.ts` starts one with 35 archived
 * Tasks and one open Task, and its `archived.json` gives this test its arguments (`archivedPort`, `archivedToken`,
 * `archivedUser`, `archivedTeam`, and `archivedIds`, the Tasks' ids newest-archived first, comma-separated).
 * `darkTheme=true` draws it dark. Skipped without them.
 */
@RunWith(AndroidJUnit4::class)
class ArchivedListLiveDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val port = args.getString("archivedPort")
    private val token = args.getString("archivedToken").orEmpty()
    private val ids = args.getString("archivedIds").orEmpty().split(',').filter { it.isNotBlank() }
    private val dark = args.getString("darkTheme") == "true"
    private val originals = mutableMapOf<String, OkHttpClient>()
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    @Suppress("UNCHECKED_CAST") private fun signedIn() = AuthSession::class.java.getDeclaredField("state\$delegate")
        .also { it.isAccessible = true }.get(auth) as MutableState<Any?>

    @Before fun before() {
        assumeTrue("Needs the archived stack's arguments", port != null && ids.size == 35)
        // Every request goes to the local backend, reached through `adb reverse`, as the stack's user.
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            val original = field.get(null) as OkHttpClient
            originals[name] = original
            field.set(null, original.newBuilder().addInterceptor { chain ->
                val request = chain.request()
                val url = request.url.newBuilder().scheme("http").host("127.0.0.1").port(port!!.toInt()).build()
                chain.proceed(request.newBuilder().url(url).header("Authorization", "Bearer $token").build())
            }.build())
        }
        val app = inst.targetContext.applicationContext as NuphosApplication
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("archived_live_$name", mode)
        }
        tokens = TokenStore(context)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.signOut()
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            signedIn().value = AuthSession.State.SignedIn(NuphosUser(args.getString("archivedUser")!!))
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            val team = args.getString("archivedTeam")!!
            store.acceptMemberships(listOf(Team(team, "E2E")), team)
        }
    }

    @After fun after() {
        if (port == null || ids.size != 35) return
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            // Without its token first, or signing out would end the stack user's session for the next test.
            if (::auth.isInitialized) {
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, null)
                auth.signOut()
            }
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun shoot(name: String) {
        compose.waitForIdle()
        Thread.sleep(350) // The sheet's slide settles after the composition is idle.
        // Gradle collects this directory after a connected run; a manual run keeps the app's own.
        val dir = args.getString("additionalTestOutputDir")?.let { java.io.File(it) }
            ?: java.io.File(inst.targetContext.externalMediaDirs.first(), "additional_test_output")
        dir.mkdirs()
        val bitmap = inst.uiAutomation.takeScreenshot()
        try {
            java.io.File(dir, "archived-live-$name-${if (dark) "dark" else "light"}.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        } finally { bitmap.recycle() }
    }

    private fun waitText(text: String, timeout: Long = 30_000) =
        compose.waitUntil(timeout) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    private fun waitTag(tag: String, present: Boolean = true) = compose.waitUntil(15_000) {
        compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() == present
    }
    private fun top(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.top

    /** Tasks as the app shows it, with the real chat behind each row. */
    private fun render() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Surface(Modifier.fillMaxSize().systemBarsPadding()) {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        val nav = rememberNavController()
                        NavHost(nav, startDestination = "home") {
                            composable("home") { AgentPage(nav, showComposer = false) }
                            composable("conversation/{sessionId}") { back ->
                                ConversationScreen(back.arguments!!.getString("sessionId")!!, false, { nav.popBackStack() }, nav)
                            }
                        }
                    }
                }
            }
        }
        waitText("Plan the quarterly roadmap review")
        waitTag("tasks-archived")
    }

    @Test fun archivedListsPagesOpensAChatAndCloses() {
        render()
        shoot("tasks")
        compose.onNodeWithTag("tasks-archived").performClick()
        waitTag("archived-sheet")
        // The first page: 30 rows, the most recently archived first, and Load more for the rest.
        compose.waitUntil(30_000) { store.archived.size == 30 && !store.archivedLoading }
        compose.runOnIdle {
            assertEquals(ids.take(30), store.archived.map { it.sessionId })
            assertEquals(true, store.archivedHasMore)
        }
        compose.onNodeWithTag("archived-title").assertTextEquals("Archived")
        compose.onNodeWithTag("archived-row:${ids[0]}").assertIsDisplayed()
        assertEquals(true, top("archived-row:${ids[0]}") < top("archived-row:${ids[1]}"))
        shoot("first-page")
        compose.onNodeWithTag("archived-list").performScrollToNode(hasText("Load more"))
        shoot("load-more")
        compose.onNodeWithText("Load more").performClick()
        compose.waitUntil(30_000) { store.archived.size == 35 && !store.archivedLoading }
        compose.runOnIdle {
            assertEquals(ids, store.archived.map { it.sessionId })
            assertFalse(store.archivedHasMore)
        }
        compose.onNodeWithTag("archived-list").performScrollToNode(hasTestTag("archived-row:${ids.last()}"))
        compose.onNodeWithText("Load more").assertDoesNotExist()
        shoot("all-rows")

        // A row closes the sheet, then opens its own chat, with the brief it was seeded with.
        val title = compose.runOnIdle { store.archived[2].title }
        compose.onNodeWithTag("archived-list").performScrollToNode(hasTestTag("archived-row:${ids[2]}"))
        compose.onNodeWithTag("archived-row:${ids[2]}").performClick()
        waitText("Brief: $title")
        compose.onNodeWithTag("archived-sheet").assertDoesNotExist()
        shoot("opened-chat")

        // Back on Tasks, Archived opens again and Done closes it.
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitTag("tasks-archived")
        compose.onNodeWithTag("archived-sheet").assertDoesNotExist()
        compose.onNodeWithTag("tasks-archived").performClick()
        waitTag("archived-sheet")
        compose.waitUntil(30_000) { !store.archivedLoading && store.archived.isNotEmpty() }
        compose.onNodeWithTag("archived-row:${ids[0]}").assertIsDisplayed()
        shoot("reopened")
        compose.onNodeWithTag("archived-done").assertTextEquals("Done").performClick()
        waitTag("archived-sheet", present = false)
        compose.onNodeWithTag("tasks-archived").assertIsDisplayed()
        shoot("closed")
    }
}
