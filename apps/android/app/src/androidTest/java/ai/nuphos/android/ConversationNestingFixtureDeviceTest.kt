package ai.nuphos.android

import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.*
import ai.nuphos.android.ui.agent.AgentPage
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** Synthetic local transport only. The outer rule blocks the real Activity's reads. */
@RunWith(AndroidJUnit4::class)
class ConversationNestingFixtureDeviceTest {
    private val compose = createAndroidComposeRule<MainActivity>()
    private val requests = CopyOnWriteArrayList<Request>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val token = "pins-fixture-no-credentials"
    private lateinit var store: AgentStore
    private lateinit var app: NuphosApplication
    private var savedAccess: Any? = null
    private var savedAuth: Any? = null
    private var savedAuthToken: String? = null
    private var preferences: Map<String, *> = emptyMap<String, Any>()
    private val entries = """[{"key":"agent-session:normal","label":"Synthetic pin"}]"""
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>

    private val network = object : ExternalResource() {
        override fun before() {
            app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            preferences = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).all.toMap()
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                savedAuth = state(app.authSession, "state").value
                val tokenField = AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }
                savedAuthToken = tokenField.get(app.authSession) as String?
                tokenField.set(app.authSession, token)
                state(app.authSession, "state").value = AuthSession.State.SignedIn(NuphosUser("pins-fixture", "pins@example.invalid", "Pins fixture"))
                AiAccess.activate(token)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val req = chain.request(); requests += req
                val path = req.url.encodedPath
                val text = when (path) {
                    "/teams/A/favorites" -> """{"revision":1,"entries":$entries}"""
                    "/agent/conversations" -> """{"conversations":${kotlinx.serialization.json.Json.encodeToString(kotlinx.serialization.builtins.ListSerializer(AgentConversation.serializer()), if (::store.isInitialized) store.conversations else emptyList())},"hasMore":false}"""
                    else -> "{}"
                }
                val code = if (path in setOf("/teams/A/favorites", "/agent/conversations")) 200 else 404
                Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                    .body(text.toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
            }
        }
        override fun after() {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (::store.isInitialized) store.disposeForConsent()
                state(AiAccess, "state", false).value = savedAccess
                state(app.authSession, "state").value = savedAuth
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(app.authSession, savedAuthToken)
                val editor = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().clear()
                preferences.forEach { (key, value) -> when(value) {
                    is String -> editor.putString(key, value)
                    is Boolean -> editor.putBoolean(key, value)
                    is Int -> editor.putInt(key, value)
                    is Long -> editor.putLong(key, value)
                    is Float -> editor.putFloat(key, value)
                    is Set<*> -> @Suppress("UNCHECKED_CAST") editor.putStringSet(key, value as Set<String>)
                } }; editor.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    private val defaultRows = listOf(AgentConversation("normal", "A", "Synthetic parent", parentSessionId = null),
        AgentConversation("child", "A", "Synthetic child", parentSessionId = "normal"),
        AgentConversation("leaf", "A", "Synthetic leaf", parentSessionId = "child", isOwner = true, unread = JsonValue.Bool(true)),
        AgentConversation("mine", "A", "Synthetic own chat", isOwner = true),
        AgentConversation("shared", "A", "Synthetic shared chat", isOwner = false))

    private fun render(rows: List<AgentConversation> = defaultRows, first: String = "Synthetic parent") {
        var readsBefore = 0
        compose.runOnIdle {
            AiAccess.grant(token)
            store = AgentStore(token, compose.activity)
            state(store, "selectedTeam").value = Team("A", "Fixture A")
            store.acceptMemberships(listOf(Team("A", "Fixture A"), Team("B", "Fixture B")))
            state(store, "phase").value = AgentStore.Phase.Loaded
            state(store, "conversations").value = rows
            readsBefore = store.loadGeneration
            val auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            compose.activity.setContent {
                NuphosTheme { androidx.compose.material3.Surface(Modifier.fillMaxSize().systemBarsPadding()) { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    val nav = rememberNavController()
                    NavHost(nav, startDestination = "history") {
                        composable("history") { AgentPage(nav) }
                        composable("conversation/{sessionId}") { back ->
                            androidx.compose.material3.Text("Opened synthetic ${back.arguments!!.getString("sessionId")!!}")
                        }
                    }
                } } }
            }
        }
        waitText(first)
        // The page refreshes the list when it resumes. A late answer would overwrite what a test sets next.
        compose.waitUntil(5_000) { store.loadGeneration > readsBefore && !store.isRefreshing }
    }
    private fun waitText(text: String) { compose.waitUntil(5_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() } }

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(350)
        val bitmap = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        val file = java.io.File(app.getExternalFilesDir(null), "nesting-$name.png")
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun syntheticLoadedPinTreeFoldsWithoutNavigationAndChildOpensItsOwnId() {
        render()
        compose.onNodeWithText("Synthetic parent").assertExists()
        compose.onNodeWithText("Synthetic child").assertExists()
        compose.onNodeWithContentDescription("Hide 2 sub-tasks").performClick()
        compose.onNodeWithText("Synthetic child").assertDoesNotExist()
        compose.onNodeWithText("My tasks").assertDoesNotExist()
        compose.onNodeWithText("Shared").assertDoesNotExist()
        compose.onNode(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.StateDescription, "Unread reply")).assertExists()
        shot("collapsed")
        compose.onNodeWithContentDescription("Show 2 sub-tasks").performClick()
        compose.onNodeWithText("Synthetic child").assertExists()
        shot("expanded")
        compose.onNodeWithText("Synthetic child").performClick()
        compose.onNodeWithText("Opened synthetic child").assertExists()
        assertTrue(requests.none { it.method != "GET" })
    }
    @Test fun syntheticFoldedLastPageStillOffersExplicitPagination() {
        render()
        compose.onNodeWithContentDescription("Hide 2 sub-tasks").performClick()
        compose.runOnIdle {
            state(store, "conversations").value = listOf(AgentConversation("normal", "A", "Synthetic parent")) +
                (0 until 20).map { AgentConversation("child-$it", "A", "Hidden $it", parentSessionId = "normal") }
        }
        // Set in a second step: until the page recomposes, its automatic load still sees the old rows,
        // whose end is on screen, and would load the next page as soon as hasMore turns true.
        compose.runOnIdle {
            state(store, "hasMore").value = true
            AgentStore::class.java.getDeclaredField("nextCursor").also { it.isAccessible = true }.set(store, "next")
        }
        shot("load-more")
        compose.onNodeWithText("Load more tasks").performClick()
        compose.waitUntil(5_000) { requests.any { it.url.queryParameter("cursor") == "next" } && !store.hasMore }
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun syntheticTasksGroupUnderProjectsWithAttentionAboveTheDivider() {
        // Relative to now, so the rows show real ages. A larger value is newer.
        val at = { rank: Long -> java.time.Instant.now().minus(java.time.Duration.ofHours(50 - rank)) }
        val site = ai.nuphos.android.model.ConversationWorkspace("/work/site")
        render(listOf(
            AgentConversation("landing", "A", "Refresh landing page", lastActiveAt = at(30), workspace = site, agentRuntime = "claude-code"),
            AgentConversation("copy", "A", "Proofread pricing copy", parentSessionId = "landing", lastActiveAt = at(20), workspace = site, agentRuntime = "codex"),
            AgentConversation("api", "A", "Add rate limits", lastActiveAt = at(10), isOwner = true, unread = JsonValue.Bool(true),
                workspace = ai.nuphos.android.model.ConversationWorkspace("/work/api"), agentRuntime = "claude-code"),
            AgentConversation("notes", "A", "Summarize standup notes", lastActiveAt = at(40), agentRuntime = "codex"),
        ), first = "Refresh landing page")
        // Unread work leads, then by newest activity, with No project for the rest.
        val order = listOf("api", "Add rate limits", "No project", "Summarize standup notes", "site", "Refresh landing page")
        val tops = order.map { compose.onNodeWithText(it).fetchSemanticsNode().boundsInRoot.top }
        assertEquals(tops.sorted(), tops)
        compose.onNodeWithTag("tasks-attention-divider").assertExists()
        // Every Task shows its runtime mark.
        assertEquals(4, compose.onAllNodesWithTag("runtime-provider-mark", useUnmergedTree = true).fetchSemanticsNodes().size)
        // The folder sits in a runtime mark's place, so a project's Tasks start one indent past its name.
        val left = { text: String -> compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.left }
        val indent = with(compose.density) { 32.dp.toPx() }
        assertEquals(indent, left("Summarize standup notes") - left("No project"), 0.5f)
        assertEquals(indent, left("Refresh landing page") - left("site"), 0.5f)
        // An unread Task's dot stays in the 26dp gutter at the list's edge, clear of the tree lines.
        val rowLeft = compose.onNodeWithTag("task-project:project:/work/api").fetchSemanticsNode().boundsInRoot.left
        val dot = compose.onNode(androidx.compose.ui.test.SemanticsMatcher.expectValue(
            androidx.compose.ui.semantics.SemanticsProperties.StateDescription, "Unread reply"), useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("dot at ${dot.left - rowLeft}..${dot.right - rowLeft}", dot.left >= rowLeft && dot.right - rowLeft <= with(compose.density) { 26.dp.toPx() })
        shot("projects")
        compose.onNodeWithTag("task-project:project:/work/site").performClick()
        compose.onNodeWithText("Refresh landing page").assertDoesNotExist()
        compose.onNodeWithText("Proofread pricing copy").assertDoesNotExist()
        shot("project-folded")
        compose.onNodeWithTag("task-project:project:/work/site").performClick()
        compose.onNodeWithText("Proofread pricing copy").assertExists()
        assertTrue(requests.none { it.method != "GET" })
    }
}
