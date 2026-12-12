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
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.BotFaces
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Inbox list against a real backend: `scripts/e2e/android-inbox-stack.ts` starts one where a Bot's two Tasks and
 * a Task of its own wait on questions, and its `inbox.json` gives this test its arguments (`inboxPort`, `inboxToken`,
 * `inboxUser`, `inboxTeam` and `inboxBot`, the Bot's session id). `darkTheme=true` draws it dark. Skipped without them.
 */
@RunWith(AndroidJUnit4::class)
class InboxListLiveDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val port = args.getString("inboxPort")
    private val token = args.getString("inboxToken").orEmpty()
    private val team = args.getString("inboxTeam").orEmpty()
    private val bot = args.getString("inboxBot").orEmpty()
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
        assumeTrue("Needs the inbox stack's arguments", port != null && team.isNotBlank() && bot.isNotBlank())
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
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("inbox_live_$name", mode)
        }
        tokens = TokenStore(context)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.signOut()
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            signedIn().value = AuthSession.State.SignedIn(NuphosUser(args.getString("inboxUser")!!))
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(Team(team, "E2E")), team)
        }
    }

    @After fun after() {
        if (port == null || team.isBlank() || bot.isBlank()) return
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
        Thread.sleep(350)
        // Gradle collects this directory after a connected run; a manual run keeps the app's own.
        val dir = args.getString("additionalTestOutputDir")?.let { java.io.File(it) }
            ?: java.io.File(inst.targetContext.externalMediaDirs.first(), "additional_test_output")
        dir.mkdirs()
        val bitmap = inst.uiAutomation.takeScreenshot()
        try {
            java.io.File(dir, "inbox-live-$name-${if (dark) "dark" else "light"}.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        } finally { bitmap.recycle() }
    }

    private fun waitTag(tag: String, count: Int = 1, timeout: Long = 30_000) = compose.waitUntil(timeout) {
        compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size == count
    }
    private fun texts(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes()
        .map { it.config[androidx.compose.ui.semantics.SemanticsProperties.Text].joinToString("") { text -> text.text } }

    @Test fun groupsTheWaitingQuestionsThenShowsCaughtUpOnceAnswered() {
        // The Bot's face is learned from the workspace's listing, as on launch.
        compose.waitUntil(30_000) { BotFaces.face(bot) != null }
        val inbox = compose.runOnIdle { store.openQuestions() }!!
        runBlocking { inbox.refresh() }
        assertEquals(3, inbox.waiting.size)
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Surface(Modifier.fillMaxSize().systemBarsPadding()) {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        InboxPage(inbox, rememberNavController(), allowed = { true })
                    }
                }
            }
        }

        // One card per source, the most recent first: the codex Task's own question, then the Bot's two.
        waitTag("inbox-question", 3)
        assertEquals(2, compose.onAllNodesWithTag("inbox-source", useUnmergedTree = true).fetchSemanticsNodes().size)
        compose.onNodeWithText("Rotate staging certificates").assertIsDisplayed()
        compose.onNodeWithText("Release Lead").assertIsDisplayed()
        val lines = texts("inbox-question-text")
        assertEquals("Rotate the staging certificate tonight?", lines[0])
        assertTrue(lines.toString(), lines.drop(1).toSet() == setOf(
            "Which region should the docs site deploy to? · Docs deploy",
            "Publish the 4.2 release notes now? · Release notes",
        ))
        assertEquals("One hairline, inside the Bot's card", 1,
            compose.onAllNodesWithTag("inbox-separator", useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(3, compose.onAllNodesWithTag("inbox-chevron", useUnmergedTree = true).fetchSemanticsNodes().size)
        shoot("list")

        // A row opens its question; Back returns to the cards.
        compose.onNodeWithText("Which region should the docs site deploy to?", substring = true).performClick()
        compose.onNodeWithTag("inbox-detail").assertIsDisplayed()
        // The real question's title, its answers pinned at the bottom, and the arrow to the asking Task.
        assertEquals(listOf("Which region should the docs site deploy to?"), texts("bot-question-title"))
        compose.onNodeWithTag("inbox-open").assertIsDisplayed()
        assertEquals(2, compose.onAllNodesWithTag("bot-question-option", useUnmergedTree = true).fetchSemanticsNodes().size)
        shoot("detail")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitTag("inbox-question", 3)

        // Every question answered elsewhere (dismissed through the real route), then a pull reads the empty Inbox.
        val scope = MainScope()
        try {
            val questions = compose.runOnIdle { inbox.waiting.toList() }
            compose.runOnIdle { questions.forEach { inbox.dismiss(it, null, scope) } }
            compose.waitUntil(30_000) { runBlocking {
                val fresh = OpenQuestions(OpenQuestions.Api(token, team)); fresh.refresh(); fresh.loaded && fresh.waiting.isEmpty()
            } }
            compose.onNodeWithTag("inbox").performTouchInput { swipeDown(startY = centerY / 2, endY = bottom) }
            waitTag("inbox.empty")
            compose.runOnIdle { assertTrue(inbox.failures.toString(), inbox.waiting.isEmpty() && inbox.failures.isEmpty()) }
            compose.onNodeWithTag("inbox-question").assertDoesNotExist()
            shoot("caught-up")
        } finally { scope.cancel() }
    }
}
