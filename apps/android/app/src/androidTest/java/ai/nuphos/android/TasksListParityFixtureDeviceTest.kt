package ai.nuphos.android

import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PlansStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.LocalPlansStore
import ai.nuphos.android.ui.agent.TreeGeometry
import ai.nuphos.android.ui.home.HomeScreen
import ai.nuphos.android.ui.theme.BrandDark
import ai.nuphos.android.ui.theme.BrandLight
import ai.nuphos.android.ui.theme.NuphosTheme
import android.content.Context
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Verifies Android Tasks list UI parity with iOS (`AgentPage.swift`, `ConversationRow.swift`,
 * `ThreadTree.swift`) and #6551 Bot-dispatched thread filtering.
 * All HTTP traffic is synthetic; `-e darkTheme true` switches to dark appearance.
 */
@RunWith(AndroidJUnit4::class)
class TasksListParityFixtureDeviceTest {
    private val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val team = Team("507f1f77bcf86cd799439011", "Preview workspace", role = "ADMINISTRATOR", isOwner = true)
    private val token = "tasks-list-parity-no-credentials"

    private lateinit var app: NuphosApplication
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var savedAuth: AuthSession
    private var savedAccess: Any? = null
    private var savedLastTeam: String? = null
    private val originals = mutableMapOf<String, OkHttpClient>()

    @Volatile private var onlyBotThreads = false
    @Volatile private var pagedBotFirstPage = false
    @Volatile private var failPage2 = false
    /** Holds back the next page 2 response until it is released. */
    @Volatile private var holdPage2: CountDownLatch? = null
    private val requestedCursors = java.util.Collections.synchronizedList(mutableListOf<String?>())

    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>

    private fun conversationsResponse(cursor: String?): Pair<Int, String> {
        val now = Instant.now()
        val tWait = now.minus(18, ChronoUnit.MINUTES).toString()
        val tUnread = now.minus(45, ChronoUnit.MINUTES).toString()
        val tParent = now.minus(1, ChronoUnit.DAYS).toString()
        val tChild1 = now.minus(26, ChronoUnit.HOURS).toString()
        val tChild2 = now.minus(28, ChronoUnit.HOURS).toString()
        val tPaused = now.minus(3, ChronoUnit.DAYS).toString()
        val botRows = listOf(
            """{"sessionId":"bot-trip","teamId":"${team.id}","title":"Trip planner","isOwner":true,"avatar":"05","agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tWait","unread":true,"activitySeq":4,"readSeq":1}""",
            """{"sessionId":"bot-child-1","teamId":"${team.id}","parentSessionId":"bot-trip","title":"Search Lisbon flights","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tUnread","unread":true,"activitySeq":4,"readSeq":1}""",
            """{"sessionId":"bot-grandchild-1","teamId":"${team.id}","parentSessionId":"bot-child-1","title":"Compare hotel rates","isOwner":true,"agentRuntime":"codex","runtimeLabel":"Codex","lastActiveAt":"$tUnread","unread":true,"activitySeq":3,"readSeq":1}""",
        )
        if (pagedBotFirstPage) {
            requestedCursors += cursor
            if (cursor == null) {
                return 200 to """{"conversations":[${botRows.joinToString(",")}],"hasMore":true,"nextCursor":"page-2"}"""
            }
            if (cursor == "page-2") {
                holdPage2?.also { holdPage2 = null }?.await(10, TimeUnit.SECONDS)
                if (failPage2) {
                    return 500 to """{"error":"temporary page 2 failure"}"""
                }
                val page2Task = """{"sessionId":"task-page-2","teamId":"${team.id}","title":"Page 2 human task","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tParent","unread":false,"activitySeq":2,"readSeq":2}"""
                return 200 to """{"conversations":[$page2Task],"hasMore":false}"""
            }
            return 200 to """{"conversations":[],"hasMore":false}"""
        }
        if (onlyBotThreads) return 200 to """{"conversations":[${botRows.joinToString(",")}],"hasMore":false}"""
        val taskRows = listOf(
            """{"sessionId":"task-waiting","teamId":"${team.id}","title":"Ship mobile release 1.38","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tWait","unread":false,"activitySeq":4,"readSeq":4,"inputRequests":[{"id":"q-ship","category":"approval","question":"Deploy to staging?","options":["Deploy","Hold"],"createdAt":"$tWait"}]}""",
            """{"sessionId":"task-unread","teamId":"${team.id}","title":"Audit push notification tokens","isOwner":true,"agentRuntime":"codex","runtimeLabel":"Codex","lastActiveAt":"$tUnread","unread":true,"activitySeq":5,"readSeq":2}""",
            """{"sessionId":"task-parent","teamId":"${team.id}","title":"Refactor Tasks list layout","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tParent","unread":false,"activitySeq":3,"readSeq":3}""",
            """{"sessionId":"task-child-1","teamId":"${team.id}","parentSessionId":"task-parent","title":"Align sub-thread tree lines","isOwner":true,"agentRuntime":"codex","runtimeLabel":"Codex","lastActiveAt":"$tChild1","unread":false,"activitySeq":2,"readSeq":2}""",
            """{"sessionId":"task-child-2","teamId":"${team.id}","parentSessionId":"task-parent","title":"Sync localized empty state","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tChild2","unread":false,"activitySeq":2,"readSeq":2}""",
            """{"sessionId":"task-paused","teamId":"${team.id}","title":"Benchmark cold start latency","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$tPaused","unread":false,"activitySeq":2,"readSeq":2,"runtimeState":{"schemaVersion":2,"state":"active","phase":"resume_disconnected","epoch":"e1","revision":2}}""",
        )
        return 200 to """{"conversations":[${(taskRows + botRows).joinToString(",")}],"hasMore":false}"""
    }

    private val network = object : ExternalResource() {
        override fun before() {
            app = inst.targetContext.applicationContext as NuphosApplication
            savedAuth = app.authSession
            val prefs = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
            savedLastTeam = prefs.getString("nuphos.workspace.lastTeamId", null)
            inst.runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                AiAccess.activate(token)
                AiAccess.grant(token)
                auth = AuthSession(app, app.tokenStore)
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
                state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                val path = request.url.encodedPath
                val (code, body) = when {
                    path == "/teams/${team.id}/agent-runtimes" ->
                        200 to """{"runtimes":[{"id":"rt-1","provider":"claude-code","label":"Claude Code","status":"active","kind":"external"}]}"""
                    path == "/teams/${team.id}/agent-runtimes/quota" -> 200 to """{"quotas":[]}"""
                    path == "/agent/devices" -> 200 to """{"devices":[]}"""
                    path == "/teams/${team.id}/favorites" -> 200 to """{"entries":[],"revision":0}"""
                    path == "/agent/credential-options" -> 200 to "{}"
                    path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" ->
                        200 to """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("bots") == "true" ->
                        200 to """{"conversations":[{"sessionId":"bot-trip","teamId":"${team.id}","title":"Trip planner","isOwner":true,"avatar":"05","agentRuntime":"claude-code"}],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("pendingDecision") == "true" ->
                        200 to (if (onlyBotThreads || pagedBotFirstPage) """{"conversations":[],"hasMore":false}"""
                        else """{"conversations":[{"sessionId":"task-waiting","teamId":"${team.id}","title":"Ship mobile release 1.38","isOwner":true,"agentRuntime":"claude-code","inputRequests":[{"id":"q-ship","category":"approval","question":"Deploy to staging?","options":["Deploy","Hold"],"createdAt":"2026-12-10T15:00:00Z"}]}],"hasMore":false}""")
                    path == "/agent/conversations" && request.url.queryParameter("sort") == "archived" ->
                        200 to """{"conversations":[{"sessionId":"arch-1","teamId":"${team.id}","title":"Old archived task","archivedAt":"2026-12-01T10:00:00Z"}],"hasMore":false}"""
                    path == "/agent/conversations" -> conversationsResponse(request.url.queryParameter("cursor"))
                    else -> 200 to "{}"
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                    .body(body.toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient
                field.set(null, client)
            }
        }

        override fun after() {
            inst.runOnMainSync {
                if (::agent.isInitialized) agent.disposeForConsent()
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, savedAuth)
                state(AiAccess, "state", false).value = savedAccess
                app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().apply {
                    if (savedLastTeam == null) remove("nuphos.workspace.lastTeamId") else putString("nuphos.workspace.lastTeamId", savedLastTeam)
                }.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        }
    }

    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    private fun mount() {
        compose.runOnIdle {
            val barStyle = if (dark) SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
                else SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
            compose.activity.enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
            agent = AgentStore(token, app)
            agent.acceptMemberships(listOf(team), team.id)
            val plans = PlansStore(token)
            val connectors = ConnectorsStore(ConnectorApi(token))
            compose.setContent {
                CompositionLocalProvider(
                    LocalAgentStore provides agent,
                    LocalAuthSession provides auth,
                    LocalPlansStore provides plans,
                    LocalConnectorsStore provides connectors,
                ) {
                    NuphosTheme(darkTheme = dark) {
                        Box(Modifier.fillMaxSize()) {
                            HomeScreen(
                                user = NuphosUser.preview,
                                nav = rememberNavController(),
                                showComposer = true,
                                startOnChats = false,
                            )
                        }
                    }
                }
            }
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-tab-agent").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-tab-agent").performClick()
    }

    private fun dp(px: Float) = px / compose.density.density

    private fun SemanticsNodeInteraction.textStyle() = mutableListOf<TextLayoutResult>().also { results ->
        fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!.invoke(results)
    }.single().layoutInput.style

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(350)
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        try {
            File(dir, "wave1a-$name-${if (dark) "dark" else "light"}.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally {
            bitmap.recycle()
        }
    }

    private fun assertColorClose(expected: Color, actual: Color, label: String) {
        assertTrue(
            "$label: expected $expected, got $actual",
            abs(expected.red - actual.red) <= 0.06f &&
                abs(expected.green - actual.green) <= 0.06f &&
                abs(expected.blue - actual.blue) <= 0.06f,
        )
    }

    @Test fun tasksListMatchesIosMeasuresHierarchyAndFiltersBotThreads() {
        onlyBotThreads = false
        pagedBotFirstPage = false
        failPage2 = false
        requestedCursors.clear()
        mount()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("conversation-row:task-waiting").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("tasks-archived").fetchSemanticsNodes().isNotEmpty() }

        // #6551: Bots and Bot-dispatched threads at any depth are hidden from the Tasks list.
        compose.onNodeWithTag("conversation-row:bot-trip").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-child-1").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-grandchild-1").assertDoesNotExist()

        // No redundant bottom "New task" button (top bar '+' creates tasks, matching iOS).
        compose.onNodeWithTag("new-task-open").assertDoesNotExist()

        // Row geometry matches iOS ListRowMetrics & ThreadTree.
        val listBounds = compose.onNodeWithTag("tasks-list").fetchSemanticsNode().boundsInRoot
        val gutterBounds = compose.onNodeWithTag("task-gutter:task-waiting", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val avatarBounds = compose.onNodeWithTag("task-avatar:task-waiting", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val childAvatarBounds = compose.onNodeWithTag("task-avatar:task-child-1", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val titleNode = compose.onNodeWithTag("task-title:task-waiting", useUnmergedTree = true)
        val titleBounds = titleNode.fetchSemanticsNode().boundsInRoot
        val stampNode = compose.onNodeWithTag("task-stamp:task-waiting", useUnmergedTree = true)
        val stampBounds = stampNode.fetchSemanticsNode().boundsInRoot
        val chevronBounds = compose.onNodeWithTag("task-chevron:task-waiting", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val metaNode = compose.onNodeWithTag("task-meta:task-waiting", useUnmergedTree = true)
        val metaBounds = metaNode.fetchSemanticsNode().boundsInRoot

        assertEquals(0f, dp(gutterBounds.left - listBounds.left), 0.75f)
        assertEquals(TreeGeometry.GUTTER.toFloat(), dp(gutterBounds.width), 0.75f)
        assertEquals(TreeGeometry.GUTTER.toFloat(), dp(avatarBounds.left - listBounds.left), 0.75f)
        assertEquals(TreeGeometry.MARK.toFloat(), dp(avatarBounds.width), 0.75f)
        assertEquals(TreeGeometry.MARK.toFloat(), dp(avatarBounds.height), 0.75f)
        assertEquals((TreeGeometry.GUTTER + TreeGeometry.INDENT).toFloat(), dp(childAvatarBounds.left - listBounds.left), 0.75f)
        assertEquals(TreeGeometry.AVATAR_TEXT_SPACING.toFloat(), dp(titleBounds.left - avatarBounds.right), 1.0f)

        // Typography matches iOS .headline (17sp SemiBold), .subheadline (15sp), .footnote (13sp).
        assertEquals(17.sp, titleNode.textStyle().fontSize)
        assertEquals(FontWeight.SemiBold, titleNode.textStyle().fontWeight)
        assertEquals(15.sp, metaNode.textStyle().fontSize)
        assertEquals(13.sp, stampNode.textStyle().fontSize)

        // Right-aligned timestamp + chevron share the title line; meta sits below without relative age.
        assertTrue("Timestamp must sit to the right of title", stampBounds.left >= titleBounds.right)
        assertTrue("Chevron must sit to the right of timestamp", chevronBounds.left >= stampBounds.right)
        val titleCenterY = (titleBounds.top + titleBounds.bottom) / 2f
        val stampCenterY = (stampBounds.top + stampBounds.bottom) / 2f
        assertTrue("Timestamp shares title line", abs(dp(stampCenterY - titleCenterY)) <= 4f)
        assertTrue("Meta sits below title", metaBounds.top >= titleBounds.bottom - 1f)
        compose.onNodeWithText("Needs your input · Claude Code", useUnmergedTree = true).assertIsDisplayed()

        // Waiting dot is 10.7dp plain ink (no amber/red per iOS #6459).
        val dotNode = compose.onNodeWithTag("task-dot:task-waiting", useUnmergedTree = true)
        val dotBounds = dotNode.fetchSemanticsNode().boundsInRoot
        assertEquals(TreeGeometry.STATUS_DOT, dp(dotBounds.width), 0.75f)
        assertEquals(TreeGeometry.STATUS_DOT, dp(dotBounds.height), 0.75f)
        val dotPixels = dotNode.captureToImage().toPixelMap()
        val dotCenterColor = dotPixels[dotPixels.width / 2, dotPixels.height / 2]
        assertColorClose(if (dark) BrandDark else BrandLight, dotCenterColor, "waiting dot ink color")

        // Paused row shows muted circle-alert (no amber dot).
        compose.onNodeWithTag("task-paused:task-paused", useUnmergedTree = true).assertExists()

        // Attention divider insets: 26dp leading, 16dp trailing.
        val dividerBounds = compose.onNodeWithTag("tasks-attention-divider").fetchSemanticsNode().boundsInRoot
        assertEquals(TreeGeometry.GUTTER.toFloat(), dp(dividerBounds.left - listBounds.left), 0.75f)
        assertEquals(TreeGeometry.TRAILING_INSET.toFloat(), dp(listBounds.right - dividerBounds.right), 0.75f)

        // Sub-thread capsule pill sits on the detail line at 24dp height without inflating row height.
        val pillBounds = compose.onNodeWithTag("task-threads:task-parent", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val parentStampBounds = compose.onNodeWithTag("task-stamp:task-parent", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertEquals(TreeGeometry.THREAD_PILL_HEIGHT.toFloat(), dp(pillBounds.height), 0.75f)
        assertTrue("Thread pill sits below timestamp line", pillBounds.top >= parentStampBounds.bottom - 4f)
        val parentRowBounds = compose.onNodeWithTag("conversation-row:task-parent").fetchSemanticsNode().boundsInRoot
        val childRowBounds = compose.onNodeWithTag("conversation-row:task-child-1").fetchSemanticsNode().boundsInRoot
        assertEquals(dp(childRowBounds.height), dp(parentRowBounds.height), 1.0f)

        capture("tasks-list")

        // Collapsing and expanding via the capsule pill hides/shows sub-threads.
        compose.onNodeWithTag("task-threads:task-parent", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("conversation-row:task-child-1").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:task-child-2").assertDoesNotExist()
        compose.onNodeWithTag("task-threads:task-parent", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("conversation-row:task-child-1").assertIsDisplayed()
    }

    @Test fun botDispatchedOnlyHistoryShowsIosEmptyState() {
        onlyBotThreads = true
        pagedBotFirstPage = false
        failPage2 = false
        requestedCursors.clear()
        mount()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("tasks.empty").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("tasks-archived").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("new-task-open").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-trip").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-child-1").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-grandchild-1").assertDoesNotExist()

        val title = compose.onNodeWithText("No tasks yet")
        val body = compose.onNodeWithText("Tasks you start show up here. Tap + to start one.")
        title.assertIsDisplayed()
        body.assertIsDisplayed()
        assertEquals(20.sp, title.textStyle().fontSize)
        assertEquals(FontWeight.SemiBold, title.textStyle().fontWeight)
        assertEquals(16.sp, body.textStyle().fontSize)
        compose.onNodeWithTag("tasks-archived").assertIsDisplayed()

        // Confirm state descriptions use iOS wording when waiting/unread items exist elsewhere.
        compose.onAllNodesWithText("Start a task from the bar below.").fetchSemanticsNodes().let {
            assertTrue("Old bottom-bar copy must not appear", it.isEmpty())
        }

        capture("tasks-empty")
    }

    @Test fun botOnlyFirstPageLoadsNextPageUntilTasksAppear() {
        onlyBotThreads = false
        pagedBotFirstPage = true
        failPage2 = false
        requestedCursors.clear()
        mount()

        // Page 1 contains only Bots/Bot-dispatched threads with hasMore=true; AgentPage must keep
        // loading page 2 automatically rather than getting stuck on "No tasks yet".
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("conversation-row:task-page-2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("conversation-row:task-page-2").assertIsDisplayed()
        compose.onNodeWithText("Page 2 human task", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("tasks.empty").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-trip").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-child-1").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-grandchild-1").assertDoesNotExist()
        assertTrue("Expected page 2 cursor to be fetched, saw $requestedCursors", "page-2" in requestedCursors)
    }

    @Test fun botOnlyPagedErrorShowsManualLoadMoreAndRecovers() {
        onlyBotThreads = false
        pagedBotFirstPage = true
        failPage2 = true
        requestedCursors.clear()
        mount()

        // When auto-loading page 2 fails while hasMore is still true, stop retrying automatically
        // and show a manual Load more fallback instead of a false "No tasks yet" empty state.
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("tasks-load-more-empty").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("tasks.empty").assertDoesNotExist()
        failPage2 = false
        compose.onNodeWithTag("tasks-load-more-empty").performClick()

        compose.waitUntil(8_000) { compose.onAllNodesWithTag("conversation-row:task-page-2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("conversation-row:task-page-2").assertIsDisplayed()
        compose.onNodeWithTag("tasks-load-more-empty").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-child-1").assertDoesNotExist()
    }

    @Test fun reloadDuringAutoLoadStillLoadsNextPage() {
        onlyBotThreads = false
        pagedBotFirstPage = true
        failPage2 = false
        requestedCursors.clear()
        val release = CountDownLatch(1)
        holdPage2 = release
        mount()
        compose.waitUntil(8_000) { "page-2" in requestedCursors }

        // A list poll reads page 1 again while page 2 is still in flight.
        val reload = compose.runOnIdle { MainScope().launch { agent.reload() } }
        compose.waitUntil(8_000) { reload.isCompleted }
        release.countDown()

        compose.waitUntil(8_000) { compose.onAllNodesWithTag("conversation-row:task-page-2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("conversation-row:task-page-2").assertIsDisplayed()

        // The next poll puts the list back to page 1 alone, so page 2 has to be read again.
        val next = compose.runOnIdle { MainScope().launch { agent.reload() } }
        compose.waitUntil(8_000) { next.isCompleted }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("conversation-row:task-page-2").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun aCancelledCallerDoesNotDropTheNextPage() {
        onlyBotThreads = false
        pagedBotFirstPage = true
        failPage2 = false
        requestedCursors.clear()
        val release = CountDownLatch(1)
        holdPage2 = release
        compose.runOnIdle {
            agent = AgentStore(token, app)
            agent.acceptMemberships(listOf(team), team.id)
        }
        val first = compose.runOnIdle { MainScope().launch { agent.reload() } }
        compose.waitUntil(8_000) { first.isCompleted }

        // The list's effect restarts while page 2 is in flight, which cancels its call.
        val caller = compose.runOnIdle { MainScope().launch { agent.loadMore() } }
        compose.waitUntil(8_000) { "page-2" in requestedCursors }
        compose.runOnIdle { caller.cancel() }
        release.countDown()

        compose.waitUntil(8_000) { agent.conversations.any { it.sessionId == "task-page-2" } }
    }
}
