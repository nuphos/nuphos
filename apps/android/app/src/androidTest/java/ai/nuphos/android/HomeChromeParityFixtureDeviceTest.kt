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
import ai.nuphos.android.ui.home.HomeChromeMetrics
import ai.nuphos.android.ui.home.HomeScreen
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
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
 * Verifies Home top/bottom bar chrome against iOS `HomeView.swift` / `TeamPickerView.swift`
 * measures, Tasks unread badge rules, and Inbox badge contrast.
 * All HTTP traffic is synthetic; `-e darkTheme true` switches to dark appearance.
 */
@RunWith(AndroidJUnit4::class)
class HomeChromeParityFixtureDeviceTest {
    private val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val team = Team("507f1f77bcf86cd799439011", "Preview workspace", role = "ADMINISTRATOR", isOwner = true)
    private val token = "home-chrome-synthetic-no-credentials"

    private lateinit var app: NuphosApplication
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var savedAuth: AuthSession
    private var savedAccess: Any? = null
    private var savedLastTeam: String? = null
    private var savedHasChats = false
    private val originals = mutableMapOf<String, OkHttpClient>()

    @Volatile private var includeUnreadTasks = true

    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>

    private val network = object : ExternalResource() {
        override fun before() {
            app = inst.targetContext.applicationContext as NuphosApplication
            savedAuth = app.authSession
            val prefs = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
            savedLastTeam = prefs.getString("nuphos.workspace.lastTeamId", null)
            savedHasChats = prefs.getBoolean("nuphos.home.hasChats", false)
            prefs.edit().putBoolean("nuphos.home.hasChats", true).commit()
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
                val body = when {
                    path == "/teams/${team.id}/agent-runtimes" ->
                        """{"runtimes":[{"id":"rt-1","provider":"claude-code","label":"Claude Code","status":"active","kind":"managed"}]}"""
                    path == "/teams/${team.id}/agent-runtimes/quota" -> """{"quotas":[]}"""
                    path == "/agent/devices" -> """{"devices":[]}"""
                    path == "/teams/${team.id}/favorites" -> """{"entries":[],"revision":0}"""
                    path == "/agent/credential-options" -> "{}"
                    path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" ->
                        if (request.url.queryParameter("scope") == "mine") {
                            """{"conversations":[
                                {"sessionId":"chat-trip","teamId":"${team.id}","kind":"channel","title":"Trip planner","isOwner":true,"lastActiveAt":"2026-12-10T15:30:00Z","lastMessage":{"text":"Flight options ready"},"faces":[{"id":"bot-trip","name":"Trip planner","agent":{"avatar":"05","provider":"claude-code"}}]},
                                {"sessionId":"chat-rel","teamId":"${team.id}","kind":"channel","group":true,"title":"release-planning","isOwner":true,"lastActiveAt":"2026-12-10T15:20:00Z","lastMessage":{"text":"Checks are green","from":"Release Eng"},"faces":[{"id":"u1","name":"Release Eng"},{"id":"u2","name":"Mobile QA"}]}
                            ],"hasMore":false}"""
                        } else {
                            """{"conversations":[],"hasMore":false}"""
                        }
                    path == "/agent/conversations" && request.url.queryParameter("bots") == "true" ->
                        """{"conversations":[{"sessionId":"bot-trip","teamId":"${team.id}","title":"Trip planner","isOwner":true,"avatar":"05","agentRuntime":"claude-code","unread":true,"activitySeq":3,"readSeq":1}],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("pendingDecision") == "true" ->
                        """{"conversations":[{"sessionId":"task-waiting","teamId":"${team.id}","title":"Review the mobile release","isOwner":true,"agentRuntime":"claude-code","inputRequests":[{"id":"q-ship","category":"approval","question":"Ship the release after checks pass?","options":["Ship","Hold"],"createdAt":"2026-12-10T15:00:00Z"}]}],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("sort") == "archived" ->
                        """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" -> {
                        val unreadFlag = if (includeUnreadTasks) "true" else "false"
                        val readSeq = if (includeUnreadTasks) 1 else 4
                        """{"conversations":[
                            {"sessionId":"task-waiting","teamId":"${team.id}","title":"Review the mobile release","isOwner":true,"agentRuntime":"claude-code","lastActiveAt":"2026-12-10T15:30:00Z","unread":true,"activitySeq":4,"readSeq":1,"inputRequests":[{"id":"q-ship","category":"approval","question":"Ship the release after checks pass?","options":["Ship","Hold"],"createdAt":"2026-12-10T15:00:00Z"}]},
                            {"sessionId":"task-unread-1","teamId":"${team.id}","title":"Review accessibility","isOwner":true,"agentRuntime":"claude-code","lastActiveAt":"2026-12-10T14:30:00Z","unread":$unreadFlag,"activitySeq":4,"readSeq":$readSeq},
                            {"sessionId":"task-unread-2","teamId":"${team.id}","title":"Clinic appointment lookup","isOwner":true,"agentRuntime":"claude-code","lastActiveAt":"2026-12-10T13:30:00Z","unread":$unreadFlag,"activitySeq":4,"readSeq":$readSeq},
                            {"sessionId":"task-bot-child","teamId":"${team.id}","parentSessionId":"bot-trip","title":"Lisbon trip task","isOwner":true,"agentRuntime":"claude-code","lastActiveAt":"2026-12-10T12:30:00Z","unread":true,"activitySeq":4,"readSeq":1},
                            {"sessionId":"task-read","teamId":"${team.id}","title":"Finished audit","isOwner":true,"agentRuntime":"claude-code","lastActiveAt":"2026-12-10T11:30:00Z","unread":false,"activitySeq":2,"readSeq":2}
                        ],"hasMore":false}"""
                    }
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
        }

        override fun after() {
            inst.runOnMainSync {
                if (::agent.isInitialized) agent.disposeForConsent()
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, savedAuth)
                state(AiAccess, "state", false).value = savedAccess
                app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().apply {
                    if (savedLastTeam == null) remove("nuphos.workspace.lastTeamId") else putString("nuphos.workspace.lastTeamId", savedLastTeam)
                    putBoolean("nuphos.home.hasChats", savedHasChats)
                }.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        }
    }

    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    private var selectedSession by mutableStateOf<String?>(null)

    private fun mount(startOnChats: Boolean = true) {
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
                                showComposer = false,
                                selectedSessionId = selectedSession,
                                startOnChats = startOnChats,
                            )
                        }
                    }
                }
            }
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-team-capsule", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("inbox-badge", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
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
            File(dir, "wave0b-$name-${if (dark) "dark" else "light"}.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun topBarMatchesIosMeasuresAndStaysConsistentAcrossTabs() {
        includeUnreadTasks = true
        mount(startOnChats = true)
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("tasks-badge", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        compose.onNodeWithTag("home-create").assertIsEnabled()

        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val bar = compose.onNodeWithTag("home-navigation-bar").fetchSemanticsNode().boundsInRoot
        val picker = compose.onNodeWithTag("home-workspace-picker").fetchSemanticsNode().boundsInRoot
        val capsule = compose.onNodeWithTag("home-team-capsule", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val avatar = compose.onNodeWithTag("home-team-avatar", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val actions = compose.onNodeWithTag("home-actions-capsule", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val account = compose.onNodeWithTag("home-account").fetchSemanticsNode().boundsInRoot
        val accountAvatar = compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val teamTextNode = compose.onNode(
            hasText(team.name) and hasAnyAncestor(hasTestTag("home-team-capsule")),
            useUnmergedTree = true,
        )
        val teamText = teamTextNode.fetchSemanticsNode().boundsInRoot

        // iOS glass capsules: both 44dp tall, team picker touch target still >= 48dp.
        assertTrue("Team picker touch target >= 48dp", dp(picker.height) >= 48f - 0.5f)
        assertEquals("Team capsule height == 44dp", HomeChromeMetrics.TEAM_CAPSULE_HEIGHT.toFloat(), dp(capsule.height), 0.75f)
        assertEquals("Actions capsule height == 44dp", HomeChromeMetrics.ACTION_ITEM_HEIGHT.toFloat(), dp(actions.height), 0.75f)
        // +, monitor and Account: 3 x 36dp frames + 4dp padding each side.
        val actionsWidth = 3 * HomeChromeMetrics.ACTION_ITEM_WIDTH + 2 * HomeChromeMetrics.ACTIONS_CAPSULE_PADDING
        assertEquals("Actions capsule width == 116dp", actionsWidth.toFloat(), dp(actions.width), 1f)
        for (tag in listOf("home-create", "home-runtimes", "home-account")) {
            val item = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot
            assertEquals("$tag width == 36dp", HomeChromeMetrics.ACTION_ITEM_WIDTH.toFloat(), dp(item.width), 0.75f)
            assertEquals("$tag height == 44dp", HomeChromeMetrics.ACTION_ITEM_HEIGHT.toFloat(), dp(item.height), 0.75f)
        }
        assertEquals("4dp padding after Account", HomeChromeMetrics.ACTIONS_CAPSULE_PADDING.toFloat(), dp(actions.right - account.right), 1f)
        assertEquals("Account avatar == 24dp", HomeChromeMetrics.ACCOUNT_AVATAR_SIZE.toFloat(), dp(accountAvatar.width), 0.75f)

        // Symmetric 16dp outer margins and vertical alignment.
        assertEquals("16dp leading margin", HomeChromeMetrics.TOP_BAR_HORIZONTAL_MARGIN.toFloat(), dp(capsule.left - root.left), 1.5f)
        assertEquals("16dp trailing margin", HomeChromeMetrics.TOP_BAR_HORIZONTAL_MARGIN.toFloat(), dp(root.right - actions.right), 1.5f)
        assertEquals("Team and actions capsules vertically aligned", capsule.center.y, actions.center.y, compose.density.density)

        // Floating tab capsule: 272 x 60dp, centred, three 88dp tabs.
        assertEquals("Tab capsule width == 272dp", HomeChromeMetrics.TAB_BAR_WIDTH.toFloat(), dp(bar.width), 0.75f)
        assertEquals("Tab capsule height == 60dp", HomeChromeMetrics.TAB_BAR_HEIGHT.toFloat(), dp(bar.height), 0.75f)
        assertEquals("Tab capsule centred", root.center.x, bar.center.x, compose.density.density)
        for (route in listOf("chats", "agent", "inbox")) {
            val tab = compose.onNodeWithTag("home-tab-$route").fetchSemanticsNode().boundsInRoot
            assertEquals("$route tab width == 88dp", HomeChromeMetrics.TAB_ITEM_WIDTH.toFloat(), dp(tab.width), 0.75f)
            assertEquals("$route tab inset 4dp", HomeChromeMetrics.TAB_BAR_PADDING.toFloat(), dp(tab.top - bar.top), 0.75f)
        }
        val botsLabel = compose.onNode(
            hasAnyAncestor(hasTestTag("home-tab-chats")) and hasText(app.getString(R.string.shell_page_bots)),
            useUnmergedTree = true,
        )
        assertEquals(10.sp, botsLabel.textStyle().fontSize)
        compose.onNodeWithTag("home-tab-chats").assertIsSelected()

        // TeamAvatar 24dp x 24dp, 8dp inside capsule leading edge, 6dp gap to 15sp semibold team name.
        assertEquals("TeamAvatar width == 24dp", HomeChromeMetrics.TEAM_AVATAR_SIZE.toFloat(), dp(avatar.width), 0.75f)
        assertEquals("TeamAvatar height == 24dp", HomeChromeMetrics.TEAM_AVATAR_SIZE.toFloat(), dp(avatar.height), 0.75f)
        assertEquals("8dp start padding before TeamAvatar", HomeChromeMetrics.TEAM_CAPSULE_START_WITH_AVATAR.toFloat(), dp(avatar.left - capsule.left), 1f)
        assertEquals("6dp gap between TeamAvatar and name", HomeChromeMetrics.TEAM_CAPSULE_SPACING.toFloat(), dp(teamText.left - avatar.right), 1f)
        assertEquals(15.sp, teamTextNode.textStyle().fontSize)
        assertEquals(FontWeight.SemiBold, teamTextNode.textStyle().fontWeight)

        capture("bots")

        // Verify top bar stays consistent across Tasks and Inbox.
        compose.onNodeWithTag("home-tab-agent").performClick()
        compose.onNodeWithTag("home-tab-agent").assertIsSelected()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Review accessibility").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-team-avatar", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).assertIsDisplayed()
        capture("tasks")

        compose.onNodeWithTag("home-tab-inbox").performClick()
        compose.onNodeWithTag("home-tab-inbox").assertIsSelected()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Ship the release after checks pass?").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-team-avatar", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).assertIsDisplayed()
        capture("inbox")

        // Opening an Inbox question hides the Home top bar so the detail's own bar takes over.
        compose.onNodeWithText("Ship the release after checks pass?").performClick()
        compose.onNodeWithTag("inbox-detail").assertIsDisplayed()
        compose.onNodeWithTag("home-workspace-picker").assertDoesNotExist()
    }

    @Test fun bottomBarShowsTasksUnreadAndInboxBadgesMatchingIosRules() {
        includeUnreadTasks = true
        mount(startOnChats = false)
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("tasks-badge", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        compose.onNodeWithTag("home-create").assertIsEnabled()

        // 2 unread standalone tasks (waiting task, bot, and bot-dispatched task are excluded).
        val tasksBadge = compose.onNodeWithTag("tasks-badge", useUnmergedTree = true)
        tasksBadge.assertIsDisplayed()
        tasksBadge.assert(SemanticsMatcher.expectValue(
            SemanticsProperties.ContentDescription,
            listOf(app.getString(R.string.shell_tasks_badge, 2)),
        ))
        compose.onNode(hasText("2") and hasAnyAncestor(hasTestTag("tasks-badge")), useUnmergedTree = true).assertIsDisplayed()

        // 1 open question in Inbox.
        val inboxBadge = compose.onNodeWithTag("inbox-badge", useUnmergedTree = true)
        inboxBadge.assertIsDisplayed()
        inboxBadge.assert(SemanticsMatcher.expectValue(
            SemanticsProperties.ContentDescription,
            listOf(app.getString(R.string.shell_inbox_badge, 1)),
        ))
        compose.onNode(hasText("1") and hasAnyAncestor(hasTestTag("inbox-badge")), useUnmergedTree = true).assertIsDisplayed()

        // Verify badge fill uses NuphosTheme danger token in both light and dark modes.
        val expectedDanger = if (dark) Color(0xFFEF6252) else Color(0xFFB91C1C)
        val badgePixels = tasksBadge.captureToImage().toPixelMap()
        val hasDangerPixel = (0 until badgePixels.width).any { x ->
            (0 until badgePixels.height).any { y -> badgePixels[x, y].toArgb() == expectedDanger.toArgb() }
        }
        assertTrue("Tasks badge should render with NuphosTheme danger color", hasDangerPixel)

        // Viewing an unread Task drops it from the badge count immediately.
        compose.runOnIdle { selectedSession = "task-unread-1" }
        compose.waitForIdle()
        compose.onNodeWithTag("tasks-badge", useUnmergedTree = true).assert(SemanticsMatcher.expectValue(
            SemanticsProperties.ContentDescription,
            listOf(app.getString(R.string.shell_tasks_badge, 1)),
        ))
    }
}
