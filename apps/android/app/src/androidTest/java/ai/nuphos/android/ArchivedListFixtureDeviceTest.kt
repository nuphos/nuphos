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
class ArchivedListFixtureDeviceTest {
    private val compose = createAndroidComposeRule<MainActivity>()
    private val requests = CopyOnWriteArrayList<Request>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val token = "archived-fixture-no-credentials"
    private lateinit var store: AgentStore
    private lateinit var app: NuphosApplication
    private var savedAccess: Any? = null
    private var savedAuth: Any? = null
    private var savedAuthToken: String? = null
    private var preferences: Map<String, *> = emptyMap<String, Any>()
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>

    /** What the stub answers for `sort=archived`. */
    @Volatile private var archivedRows: List<AgentConversation> = emptyList()
    @Volatile private var archivedFails = false
    @Volatile private var nextPageFails = false
    @Volatile private var tasks: List<AgentConversation> = emptyList()
    private val json = kotlinx.serialization.json.Json
    private fun page(rows: List<AgentConversation>, cursor: String? = null) =
        """{"conversations":${json.encodeToString(kotlinx.serialization.builtins.ListSerializer(AgentConversation.serializer()), rows)},"hasMore":${cursor != null}""" +
            (if (cursor != null) ""","nextCursor":"$cursor"}""" else "}")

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
                state(app.authSession, "state").value = AuthSession.State.SignedIn(NuphosUser("archived-fixture", "archived@example.invalid", "Archived fixture"))
                AiAccess.activate(token)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val req = chain.request(); requests += req
                val archived = req.url.queryParameter("sort") == "archived"
                val cursor = req.url.queryParameter("cursor")
                val (code, text) = when {
                    req.url.encodedPath != "/agent/conversations" -> 404 to "{}"
                    !archived -> 200 to page(tasks)
                    archivedFails || (cursor != null && nextPageFails) -> 500 to "{}"
                    cursor == "page-2" -> 200 to page(archivedRows.drop(30))
                    else -> 200 to page(archivedRows.take(30), if (archivedRows.size > 30) "page-2" else null)
                }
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

    // Relative to now, so the rows show real ages.
    private fun ago(hours: Long) = java.time.Instant.now().minus(java.time.Duration.ofHours(hours))
    private val liveTasks get() = listOf(
        AgentConversation("api", "A", "Ship the API", lastActiveAt = ago(1), isOwner = true),
        AgentConversation("tests", "A", "Run the API tests", lastActiveAt = ago(2), isOwner = true),
        AgentConversation("web", "A", "Fix the web build", lastActiveAt = ago(5), isOwner = true),
        AgentConversation("mail", "A", "Answer the support mail", lastActiveAt = ago(26), isOwner = true))
    private fun old(id: String, title: String, days: Long) =
        AgentConversation(id, "A", title, lastActiveAt = ago(days * 24 + 3), archivedAt = ago(days * 24), isOwner = true)
    private val oneArchived get() = listOf(old("agent-old", "Migrate the old database", 2))
    /** Two pages: 30 rows, then 5. The most recently archived comes first, as the server sorts them. */
    private val manyArchived get() = oneArchived + listOf(
        "Rotate the staging keys", "Draft the release notes", "Tidy the billing export", "Compare the cache options",
        "Review the onboarding copy", "Trim the Docker image", "Check the backup schedule").mapIndexed { i, title -> old("old-$i", title, 3L + i) } +
        (1..27).map { old("report-$it", "Weekly report $it", 10L + it) }

    private fun archivedReads(cursor: String? = null) = requests.count { it.url.queryParameter("sort") == "archived" && it.url.queryParameter("cursor") == cursor }

    private fun render(first: String?) {
        compose.runOnIdle {
            AiAccess.grant(token)
            store = AgentStore(token, compose.activity)
            state(store, "selectedTeam").value = Team("A", "Fixture A")
            store.acceptMemberships(listOf(Team("A", "Fixture A"), Team("B", "Fixture B")))
            state(store, "phase").value = AgentStore.Phase.Loaded
            state(store, "conversations").value = tasks
            val auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            compose.activity.setContent {
                NuphosTheme { androidx.compose.material3.Surface(Modifier.fillMaxSize().systemBarsPadding()) { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    val nav = rememberNavController()
                    NavHost(nav, startDestination = "home") {
                        composable("home") { AgentPage(nav) }
                        composable("conversation/{sessionId}") { back ->
                            val id = back.arguments!!.getString("sessionId")!!
                            // The title the real screen reads: the session the list retained for this row.
                            androidx.compose.material3.Text("Opened synthetic $id: ${store.session(id, "untitled").title}")
                        }
                    }
                } } }
            }
        }
        if (first != null) waitText(first)
        // The store reads the archived rows once for the team, with the list.
        compose.waitUntil(5_000) { archivedReads() > 0 && !store.archivedLoading && !store.isRefreshing }
        compose.waitForIdle()
    }
    private fun waitText(text: String) { compose.waitUntil(5_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() } }
    private fun top(text: String) = compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.top

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(350)
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        // Gradle collects this directory after a connected run; a manual run keeps the app's own.
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { java.io.File(it) } ?: app.getExternalFilesDir(null)
        val file = java.io.File(dir, "archived-$name.png")
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun syntheticTasksEndWithArchivedOnlyOnceSomethingIsArchived() {
        tasks = liveTasks
        render("Ship the API")
        compose.onNodeWithTag("tasks-archived").assertDoesNotExist()
        archivedRows = oneArchived
        compose.onNodeWithTag("chat-history-refresh").performTouchInput { swipeDown() }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("tasks-archived").fetchSemanticsNodes().isNotEmpty() }
        // The last row, below every Task, and not one of the archived rows themselves.
        val entry = compose.onNodeWithTag("tasks-archived").assertHasClickAction().fetchSemanticsNode().boundsInRoot.top
        assertTrue(liveTasks.all { top(it.title) < entry })
        compose.onNodeWithText("Migrate the old database").assertDoesNotExist()
        shot("tasks-last-row")
        val first = requests.first { it.url.queryParameter("sort") == "archived" }.url
        assertEquals(listOf("mine", "30", null, null), listOf("scope", "limit", "archived", "cursor").map(first::queryParameter))
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun syntheticFailedArchivedReadStillShowsTheEntryAndRetryRecovers() {
        tasks = liveTasks
        archivedFails = true
        render("Ship the API")
        compose.onNodeWithTag("tasks-archived").performClick()
        waitText("Retry")
        compose.onNodeWithText("Load more").assertDoesNotExist()
        shot("retry")
        archivedRows = oneArchived
        archivedFails = false
        compose.onNodeWithText("Retry").performClick()
        waitText("Migrate the old database")
        compose.onNodeWithText("Retry").assertDoesNotExist()
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun syntheticEmptyTasksOfferArchivedAndTheRowOpensItsChat() {
        archivedRows = oneArchived
        render("No tasks yet")
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("tasks-archived").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(top("No tasks yet") < compose.onNodeWithTag("tasks-archived").fetchSemanticsNode().boundsInRoot.top)
        shot("empty-state")
        val before = archivedReads()
        compose.onNodeWithTag("tasks-archived").performClick()
        waitText("Migrate the old database")
        // Each opening reads the list again; it has no pull of its own, as on iOS.
        compose.waitUntil(5_000) { archivedReads() >= before + 1 }
        compose.onNodeWithTag("archived-refresh").assertDoesNotExist()
        compose.onNodeWithTag("archived-done").assertTextEquals("Done").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("archived-sheet").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("tasks-archived").performClick()
        compose.waitUntil(5_000) { archivedReads() >= before + 2 }
        waitText("Migrate the old database")
        compose.onNodeWithText("Load more").assertDoesNotExist()
        compose.onNodeWithText("Retry").assertDoesNotExist()
        // The list has no restore of its own.
        compose.onNodeWithText("Restore").assertDoesNotExist()
        shot("list")
        compose.onNodeWithTag("archived-row:agent-old").assertHasClickAction().performClick()
        // The sheet closes first, then the chat opens.
        waitText("Opened synthetic agent-old: Migrate the old database")
        compose.onNodeWithTag("archived-sheet").assertDoesNotExist()
        // Back returns to Tasks, with the sheet still closed.
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitText("No tasks yet")
        compose.waitForIdle()
        compose.onNodeWithTag("archived-sheet").assertDoesNotExist()
        assertTrue(requests.none { it.method != "GET" })
    }

    /** `ArchivedList.swift`'s inline bar, row and separator measures, read back from the layout. */
    @Test fun syntheticArchivedSheetUsesTheIosMeasures() {
        tasks = liveTasks
        archivedRows = manyArchived
        render("Ship the API")
        compose.onNodeWithTag("tasks-archived").performClick()
        waitText("Migrate the old database")
        val density = compose.activity.resources.displayMetrics.density
        fun dp(px: Float) = px / density
        val sheet = compose.onNodeWithTag("archived-sheet").fetchSemanticsNode().boundsInRoot
        // Inline: the title centred in the bar, Done at its end, and no close mark.
        val title = compose.onNodeWithTag("archived-title").assertTextEquals("Archived").fetchSemanticsNode().boundsInRoot
        assertEquals(sheet.center.x, title.center.x, density)
        assertEquals(38f, dp(title.center.y - sheet.top), 1f)
        val done = compose.onNodeWithTag("archived-done").assertHasClickAction().fetchSemanticsNode().boundsInRoot
        assertEquals(title.center.y, done.center.y, density)
        assertTrue(done.left > title.right)
        // The shared sheet header's inset: the button's circle 16 from the edge, its tap area 14.
        assertEquals(ai.nuphos.android.ui.components.NuphosSheetHeaderDefaults.HorizontalPadding.value, dp(sheet.right - done.right), 0.5f)
        compose.onNodeWithContentDescription("Close").assertDoesNotExist()
        // A row: 74 tall (44 inside the cell's 15 margins), the title 3 over the time, both 16 in.
        val row = compose.onNodeWithTag("archived-row:agent-old").fetchSemanticsNode().boundsInRoot
        assertEquals(74f, dp(row.height), 0.5f)
        val rowTitle = compose.onNodeWithText("Migrate the old database", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val time = compose.onNodeWithText(HistoryTime.format(manyArchived.first().lastActiveAt), useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertEquals(3f, dp(time.top - rowTitle.bottom), 0.5f)
        assertEquals(16f, dp(rowTitle.left - row.left), 0.5f)
        assertEquals(16f, dp(time.left - row.left), 0.5f)
        // Separators: one at the list's top, above the first row, and one under each, 1 thick and inset 16 at both ends.
        val list = compose.onNodeWithTag("archived-list").fetchSemanticsNode().boundsInRoot
        // Under the shared sheet header: its 10 inset and 56 bar.
        val header = ai.nuphos.android.ui.components.NuphosSheetHeaderDefaults.let { it.TopInset + it.Height }
        // The list itself runs behind the header (it fades under it), so its first separator is where it rests.
        assertEquals(0f, dp(list.top - sheet.top), 1f)
        val dividers = compose.onAllNodesWithTag("archived-divider", useUnmergedTree = true).fetchSemanticsNodes().map { it.boundsInRoot }
        val above = dividers.first()
        assertEquals(header.value, dp(above.top - sheet.top), 1f)
        assertEquals(above.bottom, row.top, 1f)
        val under = dividers.first { it.top >= row.bottom - 0.5f }
        assertEquals(row.bottom, under.top, 1f)
        for (divider in listOf(above, under)) {
            assertEquals(16f, dp(divider.left - sheet.left), 0.5f)
            assertEquals(16f, dp(sheet.right - divider.right), 0.5f)
            assertEquals(1f, dp(divider.height), 0.5f)
        }
        shot("measures")
    }

    @Test fun syntheticArchivedListPagesByThirtyAndLoadsMore() {
        tasks = liveTasks
        archivedRows = manyArchived
        render("Ship the API")
        compose.onNodeWithTag("tasks-archived").performClick()
        waitText("Migrate the old database")
        compose.runOnIdle { assertEquals(manyArchived.take(30).map { it.sessionId }, store.archived.map { it.sessionId }) }
        assertTrue(top("Migrate the old database") < top("Rotate the staging keys"))
        compose.onNodeWithTag("archived-list").performScrollToNode(hasText("Load more"))
        shot("load-more")
        compose.onNodeWithText("Load more").performClick()
        compose.waitUntil(5_000) { archivedReads("page-2") == 1 && store.archived.size == 35 && !store.archivedHasMore }
        compose.runOnIdle { assertEquals(manyArchived.map { it.sessionId }, store.archived.map { it.sessionId }) }
        compose.onNodeWithTag("archived-list").performScrollToNode(hasText("Weekly report 27"))
        compose.onNodeWithText("Load more").assertDoesNotExist()
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun syntheticFailedNextPageKeepsTheRowsAndRetriesThatPage() {
        tasks = liveTasks
        archivedRows = manyArchived
        render("Ship the API")
        compose.onNodeWithTag("tasks-archived").performClick()
        waitText("Migrate the old database")
        nextPageFails = true
        compose.onNodeWithTag("archived-list").performScrollToNode(hasText("Load more"))
        compose.onNodeWithText("Load more").performClick()
        waitText("Retry")
        compose.runOnIdle { assertEquals(30, store.archived.size) }
        shot("retry-next-page")
        nextPageFails = false
        val before = archivedReads()
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(5_000) { store.archived.size == 35 && !store.archivedFailed }
        // The page that failed, not the first one again.
        assertEquals(before, archivedReads())
        assertEquals(2, archivedReads("page-2"))
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun syntheticFailedReopenWithRowsShownRetriesTheFirstPage() {
        tasks = liveTasks
        archivedRows = manyArchived
        render("Ship the API")
        compose.onNodeWithTag("tasks-archived").performClick()
        waitText("Migrate the old database")
        compose.onNodeWithTag("archived-done").assertTextEquals("Done").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("archived-sheet").fetchSemanticsNodes().isEmpty() }
        archivedFails = true
        // Opening again reads the first page, which fails: the rows read before stay.
        compose.onNodeWithTag("tasks-archived").performClick()
        compose.waitUntil(5_000) { store.archivedFailed && !store.archivedLoading }
        compose.runOnIdle { assertEquals(30, store.archived.size) }
        compose.onNodeWithTag("archived-list").performScrollToNode(hasText("Retry"))
        // Meanwhile one conversation was restored and another archived.
        val fresh = AgentConversation("fresh", "A", "Archive the old dashboards", lastActiveAt = ago(2), archivedAt = ago(1), isOwner = true)
        archivedRows = listOf(fresh) + manyArchived.drop(1)
        archivedFails = false
        val before = requests.count { it.url.queryParameter("sort") == "archived" }
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(5_000) { requests.count { it.url.queryParameter("sort") == "archived" } > before && !store.archivedLoading && !store.archivedFailed }
        // The read that failed was the first page: Retry replaces the rows instead of appending page 2.
        assertEquals(0, archivedReads("page-2"))
        compose.runOnIdle { assertEquals(archivedRows.take(30).map { it.sessionId }, store.archived.map { it.sessionId }) }
        compose.onNodeWithText("Retry").assertDoesNotExist()
        assertTrue(requests.none { it.method != "GET" })
    }
}
