package ai.nuphos.android

import android.content.Context
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.ui.Modifier
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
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
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assume.assumeTrue

/** Synthetic local transport only. The outer rule blocks the real Activity's reads. */
@RunWith(AndroidJUnit4::class)
class PullRefreshFixtureDeviceTest {
    private val compose = createAndroidComposeRule<MainActivity>()
    private val requests = CopyOnWriteArrayList<Request>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val token = "refresh-fixture-no-credentials"
    private lateinit var navController: androidx.navigation.NavHostController
    private lateinit var store: AgentStore
    private lateinit var app: NuphosApplication
    private lateinit var fixtureAuth: AuthSession
    private var savedAccess: Any? = null
    private var savedAuth: Any? = null
    private var savedAuthToken: String? = null
    private var preferences: Map<String, *> = emptyMap<String, Any>()
    @Volatile private var sortHistory = false
    @Volatile private var treeHistory = false
    @Volatile private var failHistory = false
    @Volatile private var holdPage = false
    @Volatile private var holdHistory = false
    @Volatile private var historyTitle = "Normal history"
    private val historyHeld = CountDownLatch(1)
    private val historyRelease = CountDownLatch(1)
    @Volatile private var emptyHistory = false
    @Volatile private var failFavorites = false
    // Home's floating bars as LocalNuphosChromeInsets reports them. None by default, as in a standalone page.
    private var chrome = PaddingValues(0.dp)
    @Volatile private var entries = """[{"key":"agent-session:beyond","label":"Beyond first page"},{"key":"agent-session:normal","label":"Normal pin"},{"key":"agent-session:denied","label":"Stale pin"},{"href":"/dashboard","label":"Dashboard"}]"""
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>

    private val network = object : ExternalResource() {
        override fun before() {
            // A fresh install otherwise prompts for notifications on top of the first test.
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
                InstrumentationRegistry.getInstrumentation().targetContext.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
            app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            preferences = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).all.toMap()
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                savedAuth = state(app.authSession, "state").value
                val tokenField = AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }
                savedAuthToken = tokenField.get(app.authSession) as String?
                tokenField.set(app.authSession, token)
                state(app.authSession, "state").value = AuthSession.State.SignedIn(NuphosUser("refresh-fixture", "refresh@example.invalid", "Refresh fixture"))
                AiAccess.activate(token)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val req = chain.request()
                if (ChatsFixture.isListing(req)) return@addInterceptor ChatsFixture.empty(req)
                requests += req
                val path = req.url.encodedPath
                var code = 200
                val text = when {
                    path == "/auth/ai-consent" -> """{"version":"${AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                    path == "/teams/aaaaaaaaaaaaaaaaaaaaaaaa/favorites" -> {
                        if (failFavorites) { code = 503; "{}" }
                        else """{"revision":1,"entries":$entries}"""
                    }
                    path == "/teams/bbbbbbbbbbbbbbbbbbbbbbbb/favorites" -> """{"revision":1,"entries":[{"key":"agent-session:b","label":"Team B pin"}]}"""
                    // Nothing archived: these tests read the history list.
                    path == "/agent/conversations" && req.url.queryParameter("sort") == "archived" -> """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" -> {
                        val title = historyTitle
                        val order = req.url.queryParameter("sort")
                        if (isHistory(req) && ((holdHistory && req.url.queryParameter("cursor") == null) || (holdPage && req.url.queryParameter("cursor") != null))) {
                            holdHistory = false; holdPage = false; historyHeld.countDown()
                            check(historyRelease.await(15, TimeUnit.SECONDS))
                        }
                        if (failHistory) { code = 503; "{}" }
                        else if (sortHistory) {
                            val recent = """{"sessionId":"recent","teamId":"${req.url.queryParameter("teamId")}","title":"Older chat, recent activity","createdAt":"2026-01-01T00:00:00Z","lastActiveAt":"2026-10-22T00:00:00Z"}"""
                            val created = """{"sessionId":"created","teamId":"${req.url.queryParameter("teamId")}","title":"Newer chat, older activity","createdAt":"2026-10-01T00:00:00Z","lastActiveAt":"2026-10-02T00:00:00Z"}"""
                            val rows = if (order == "created") "$created,$recent" else "$recent,$created"
                            """{"conversations":[$rows],"nextCursor":"${order}-cursor","hasMore":false}"""
                        }
                        else if (treeHistory) """{"conversations":[{"sessionId":"parent","teamId":"aaaaaaaaaaaaaaaaaaaaaaaa","title":"Synthetic parent","isOwner":true},{"sessionId":"child","teamId":"aaaaaaaaaaaaaaaaaaaaaaaa","title":"Synthetic child","parentSessionId":"parent","isOwner":true}],"hasMore":false}"""
                        else if (emptyHistory) """{"conversations":[],"hasMore":false}""" else
                        """{"conversations":[{"sessionId":"normal","teamId":"${req.url.queryParameter("teamId")}","title":"$title"}],"hasMore":false}"""
                    }
                    else -> { code = 404; "{}" }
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
            historyRelease.countDown()
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (::store.isInitialized) store.disposeForConsent()
                if (::fixtureAuth.isInitialized) fixtureAuth.composerDrafts.clear()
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

    private fun render() {
        compose.runOnIdle {
            AiAccess.grant(token)
            store = AgentStore(token, compose.activity)
            state(store, "selectedTeam").value = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
            store.acceptMemberships(listOf(Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A"), Team("bbbbbbbbbbbbbbbbbbbbbbbb", "Fixture B")))
            state(store, "phase").value = AgentStore.Phase.Loaded
            state(store, "conversations").value = if (emptyHistory) emptyList<AgentConversation>() else listOf(AgentConversation("normal", "aaaaaaaaaaaaaaaaaaaaaaaa", "Normal history"))
            fixtureAuth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(fixtureAuth, token)
            state(fixtureAuth, "state").value = AuthSession.State.SignedIn(NuphosUser("refresh-fixture", "refresh@example.invalid", "Refresh fixture"))
            fixtureAuth.composerDrafts.onIdentity("refresh-fixture")
            val auth = fixtureAuth
            compose.activity.setContent {
                NuphosTheme { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    val nav = rememberNavController()
                    navController = nav
                    androidx.compose.runtime.SideEffect {
                        androidx.core.view.WindowCompat.getInsetsController(compose.activity.window, compose.activity.window.decorView).apply {
                            isAppearanceLightStatusBars = true
                            isAppearanceLightNavigationBars = true
                        }
                    }
                    androidx.compose.material3.Surface(Modifier.fillMaxSize()) {
                        androidx.compose.foundation.layout.Box(Modifier.systemBarsPadding()) {
                            NavHost(nav, startDestination = "history") {
                                composable("history") {
                                    androidx.compose.foundation.layout.Column {
                                        androidx.compose.foundation.layout.Box(Modifier.weight(1f)) {
                                            CompositionLocalProvider(LocalNuphosChromeInsets provides chrome) { AgentPage(nav) }
                                        }
                                        // Standalone harness launcher (the real Home screen opens NewTaskSheet from the top bar '+').
                                        ai.nuphos.android.ui.agent.NewChatComposer(nav)
                                    }
                                }
                                composable("fixture-detail") { androidx.compose.material3.Text("Synthetic detail") }
                            }
                        }
                    }
                } }
            }
        }
        compose.waitUntil(5_000) { !store.isRefreshing }
        compose.waitUntil(5_000) {
            try { compose.onAllNodesWithTag("chat-history-refresh").fetchSemanticsNodes().isNotEmpty() }
            catch (_: IllegalStateException) { false }
        }
        compose.waitForIdle()
    }
    private fun waitText(text: String) { compose.waitUntil(5_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() } }

    private fun shot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("refreshEvidence") != "true") return
        compose.waitForIdle(); Thread.sleep(350)
        val bitmap = requireNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot())
        java.io.File(app.getExternalFilesDir(null), "refresh-$name.png").outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }

    private fun assertCentered(title: String) {
        val viewport = compose.onNodeWithTag("chat-history-refresh").fetchSemanticsNode().boundsInRoot
        val label = compose.onNodeWithText(title).fetchSemanticsNode().boundsInRoot
        assertTrue("Empty/error content should remain centered in the viewport",
            kotlin.math.abs(label.center.y - viewport.center.y) < viewport.height * 0.2f)
    }
    private fun hideKeyboard() {
        compose.runOnIdle {
            val keyboard = compose.activity.getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager
            keyboard.hideSoftInputFromWindow(compose.activity.window.decorView.windowToken, 0)
        }
    }

    // The history list only: chats, Bots, open questions and the Archived list are read from the same path.
    private fun isHistory(request: okhttp3.Request) = request.url.encodedPath == "/agent/conversations" &&
        // One read of the list is one `mine` read; `shared` follows it.
        request.url.queryParameter("scope") == "mine" &&
        request.url.queryParameterNames.none { it in setOf("kind", "bots", "pendingDecision") } &&
        request.url.queryParameter("sort") != "archived"
    private fun historyReads() = requests.count(::isHistory)
    private fun pinReads() = requests.count { it.url.encodedPath == "/teams/aaaaaaaaaaaaaaaaaaaaaaaa/favorites" }
    private fun pull() {
        compose.onNodeWithTag("chat-history-refresh").performTouchInput {
            swipeDown(startY = height * 0.1f, endY = height * 0.95f, durationMillis = 700)
        }
    }
    private fun settled() { compose.waitUntil(10_000) { !store.isRefreshing && store.phase != AgentStore.Phase.Loading } }

    @Test fun initialRefreshShowsOnlyTheCenteredLoadingIndicator() {
        render()
        holdHistory = true
        compose.runOnIdle {
            state(store, "phase").value = AgentStore.Phase.Loading
            state(store, "conversations").value = emptyList<AgentConversation>()
            store.refresh()
        }
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        waitText("Loading tasks…")
        compose.onAllNodes(SemanticsMatcher.keyIsDefined(
            androidx.compose.ui.semantics.SemanticsProperties.ProgressBarRangeInfo), useUnmergedTree = true)
            .assertCountEquals(1)
        shot("initial-single-indicator")
        historyRelease.countDown()
        settled()
        waitText("Normal history")
        compose.onNodeWithText("Loading tasks…").assertDoesNotExist()
    }

    @Test fun resumeReadsNewRemoteHistoryWithoutRelaunch() {
        render()
        val reads = historyReads()
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.STARTED)
        historyTitle = "Created on another client"
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        waitText("Created on another client"); settled()
        assertEquals(reads + 1, historyReads())
        shot("resume-remote-light")
    }

    @Test fun resumeSupersedesReadStartedBeforeBackgrounding() {
        render()
        holdHistory = true; historyTitle = "Pre-background snapshot"
        compose.runOnIdle { store.refresh() }
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.STARTED)
        historyTitle = "Latest remote snapshot"
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        waitText("Latest remote snapshot"); settled()
        historyRelease.countDown()
        Thread.sleep(200); compose.waitForIdle()
        compose.onNodeWithText("Pre-background snapshot").assertDoesNotExist()
        compose.onNodeWithText("Latest remote snapshot").assertExists()
        shot("resume-inflight-light")
    }

    @Test fun returningFromDetailRefreshesWithFixedSelectors() {
        render()
        compose.runOnIdle { navController.navigate("fixture-detail") }
        waitText("Synthetic detail")
        val reads = historyReads()
        historyTitle = "Remote result"
        compose.runOnIdle { navController.popBackStack() }
        waitText("Remote result"); settled()
        assertEquals(reads + 1, historyReads())
        val last = requests.last(::isHistory)
        assertEquals("activity", last.url.queryParameter("sort"))
        assertNull(last.url.queryParameter("search"))
        assertEquals("mine", last.url.queryParameter("scope"))
        assertEquals("exclude", last.url.queryParameter("archived"))
        shot("return-light")
    }

    @Test fun actualGestureRefreshesHistoryAndFailureCanRetry() {
        render()
        shot("before-light")
        if (InstrumentationRegistry.getArguments().getString("refreshVideo") == "true") Thread.sleep(5000)
        val reads = historyReads()
        val favorites = pinReads()
        historyTitle = "Fresh history"
        pull(); waitText("Fresh history"); settled(); shot("success-light")
        assertEquals(reads + 1, historyReads())
        assertTrue("Refreshing also reloads the restored favorites", pinReads() > favorites)
        failHistory = true
        pull(); waitText("Could not refresh tasks. Showing last loaded history."); settled()
        shot("failed-retains-light")
        compose.onNodeWithText("Fresh history").assertExists()
        failHistory = false; historyTitle = "Recovered history"
        pull(); waitText("Recovered history"); settled(); shot("retry-light")
        if (InstrumentationRegistry.getArguments().getString("refreshVideo") == "true") Thread.sleep(3000)
        assertNull(store.phaseError)
    }

    @Test fun thePullSpinnerShowsBelowHomesTopBar() {
        val bar = 96.dp
        chrome = PaddingValues(top = bar); render()
        holdHistory = true; historyTitle = "Refreshed below the bar"
        pull()
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        val spinner = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)
        compose.waitUntil(4_000) { compose.onAllNodes(spinner, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        val rect = compose.onNode(spinner, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val page = compose.onNodeWithTag("chat-history-refresh").fetchSemanticsNode().boundsInRoot
        shot("pull-below-bar-light")
        historyRelease.countDown(); waitText("Refreshed below the bar"); settled()
        val barBottom = page.top + with(compose.density) { bar.toPx() }
        assertTrue("The pull spinner starts at ${rect.top}px, under the top bar that ends at ${barBottom}px", rect.top >= barBottom - 0.5f)
    }

    @Test fun theRefreshErrorRowShowsBelowHomesTopBar() {
        val bar = 96.dp
        chrome = PaddingValues(top = bar); render()
        val failed = "Could not refresh tasks. Showing last loaded history."
        val barBottom = compose.onNodeWithTag("chat-history-refresh").fetchSemanticsNode().boundsInRoot.top + with(compose.density) { bar.toPx() }
        val gap = compose.onNodeWithText("Normal history").fetchSemanticsNode().boundsInRoot.top - barBottom
        failHistory = true
        pull(); waitText(failed); settled()
        shot("error-row-below-bar-light")
        val text = compose.onNodeWithText(failed).fetchSemanticsNode().boundsInRoot
        val retry = compose.onNodeWithText("Retry history").fetchSemanticsNode().boundsInRoot
        val first = compose.onNodeWithText("Normal history").fetchSemanticsNode().boundsInRoot
        assertTrue("The refresh error text starts at ${text.top}px, under the top bar that ends at ${barBottom}px", text.top >= barBottom - 0.5f)
        assertTrue("Retry starts at ${retry.top}px, under the top bar that ends at ${barBottom}px", retry.top >= barBottom - 0.5f)
        // The row takes the place under the bar; the list does not add the bar's inset again below it.
        val slack = with(compose.density) { 8.dp.toPx() }
        assertTrue("The first task starts at ${first.top}px, ${first.top - retry.bottom}px below Retry; it sat ${gap}px below the bar",
            first.top - retry.bottom <= gap + slack)
        failHistory = false; historyTitle = "Recovered below the bar"
        compose.onNodeWithText("Retry history").performClick()
        waitText("Recovered below the bar"); settled()
        assertNull(store.phaseError)
    }

    @Test fun emptyStillAcceptsGesture() {
        emptyHistory = true; entries = "[]"; render()
        waitText("No tasks yet"); assertCentered("No tasks yet"); shot("empty-light")
        val reads = historyReads()
        pull(); compose.waitUntil(5_000) { historyReads() > reads }; settled()
    }

    @Test fun repeatedRefreshAndPaginationAreBlockedAndLateWorkspaceResultIsRejected() {
        render()
        holdHistory = true; historyTitle = "Late A history"
        compose.runOnIdle { store.refresh() }
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        shot("refreshing-light")
        val reads = historyReads()
        compose.runOnIdle {
            store.refresh()
            state(store, "hasMore").value = true
            AgentStore::class.java.getDeclaredField("nextCursor").also { it.isAccessible = true }.set(store, "cursor")
        }
        runBlocking(Dispatchers.Main) { store.loadMore() }
        assertEquals(reads, historyReads())
        historyTitle = "Team B history"
        compose.runOnIdle { store.select(Team("bbbbbbbbbbbbbbbbbbbbbbbb", "Fixture B")) }
        waitText("Team B history")
        historyRelease.countDown(); settled()
        compose.onNodeWithText("Late A history").assertDoesNotExist()
        assertEquals("bbbbbbbbbbbbbbbbbbbbbbbb", store.selectedTeam?.id)
    }

    @Test fun initialErrorSurfaceCanPullToRecoverAndAccountRevocationRejectsHeldRead() {
        emptyHistory = true; entries = "[]"; render()
        compose.runOnIdle { state(store, "phase").value = AgentStore.Phase.Failed }
        waitText("Couldn't load tasks"); assertCentered("Couldn't load tasks"); shot("initial-error-light")
        emptyHistory = false; historyTitle = "Recovered from initial error"
        pull(); waitText("Recovered from initial error"); settled()
        holdHistory = true; historyTitle = "Wrong account response"
        compose.runOnIdle { store.refresh() }
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        compose.runOnIdle { AiAccess.activate("different-account"); AiAccess.grant("different-account") }
        historyRelease.countDown()
        compose.waitUntil(5_000) { !store.isRefreshing }
        compose.onNodeWithText("Wrong account response").assertDoesNotExist()
        assertTrue(store.conversations.isEmpty())
    }

    @Test fun refreshingPreservesTreeFoldAndUnsentComposerDraft() {
        treeHistory = true; entries = "[]"; render()
        compose.runOnIdle { store.refresh() }
        waitText("Synthetic child"); settled()
        compose.onNodeWithContentDescription(app.resources.getQuantityString(R.plurals.agent_hide_sub_agents, 1, 1)).performClick()
        compose.onNodeWithText("Synthetic child").assertDoesNotExist()
        compose.onNodeWithTag("new-task-open").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("Unsent refresh fixture draft")
        compose.onNodeWithText("Unsent refresh fixture draft").assertExists()
        hideKeyboard()
        compose.onNodeWithTag("new-task-cancel").performClick()
        pull(); settled()
        compose.onNodeWithText("Synthetic child").assertDoesNotExist()
        compose.onNodeWithTag("new-task-open").performClick()
        compose.onNodeWithText("Unsent refresh fixture draft").assertExists()
        shot("fold-draft-light")
    }

    @Test fun aPageAlreadyInFlightCannotAppendOverNewFirstPage() {
        render()
        val work = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        holdPage = true; historyTitle = "Stale cursor page"
        compose.runOnIdle {
            state(store, "hasMore").value = true
            AgentStore::class.java.getDeclaredField("nextCursor").also { it.isAccessible = true }.set(store, "cursor")
            work.launch { store.loadMore() }
        }
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        historyTitle = "Fresh first page"
        compose.runOnIdle { store.refresh() }
        waitText("Fresh first page"); settled()
        historyRelease.countDown()
        compose.waitUntil(5_000) { work.coroutineContext[Job]?.children?.none() == true }
        compose.onNodeWithText("Stale cursor page").assertDoesNotExist()
        assertEquals(1, store.conversations.size)
        assertEquals(1, requests.count { it.url.queryParameter("cursor") != null })
        work.cancel()
    }

    @Test fun cancelledInitialReadEndsLoadingAndCanBeRetried() {
        emptyHistory = true; entries = "[]"; render()
        val work = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        holdHistory = true
        compose.runOnIdle {
            state(store, "phase").value = AgentStore.Phase.Idle
            work.launch { store.reload() }
        }
        assertTrue(historyHeld.await(5, TimeUnit.SECONDS))
        work.cancel(); historyRelease.countDown()
        waitText("Couldn't load tasks")
        assertEquals(AgentStore.Phase.Failed, store.phase)
        assertFalse(store.isRefreshing)
        emptyHistory = false; historyTitle = "Recovered interrupted refresh"
        pull(); waitText("Recovered interrupted refresh"); settled()
    }
    @Test fun agentsListUsesRecentActivityOrderLikeIos() {
        sortHistory = true; render()
        compose.runOnIdle { store.refresh() }
        waitText("Older chat, recent activity"); settled()
        assertEquals(listOf("recent", "created"), store.conversations.map { it.sessionId })
        val reads = requests.filter(::isHistory)
        assertTrue(reads.isNotEmpty())
        assertTrue(reads.all { it.url.queryParameter("sort") == "activity" && it.url.queryParameter("scope") == "mine" && it.url.queryParameter("archived") == "exclude" })
        shot("activity-order-light")
        compose.runOnIdle {
            state(store, "hasMore").value = true
            // A page that failed leaves its cursor to ask for again.
            ai.nuphos.android.session.AgentStore::class.java.getDeclaredField("nextCursor").also { it.isAccessible = true }.set(store, "activity-cursor")
        }
        runBlocking(Dispatchers.Main) { store.loadMore() }
        val page = requests.last(::isHistory)
        assertEquals("activity-cursor", page.url.queryParameter("cursor"))
        assertEquals("activity", page.url.queryParameter("sort"))
        assertEquals(listOf("recent", "created"), store.conversations.map { it.sessionId })
    }

}
