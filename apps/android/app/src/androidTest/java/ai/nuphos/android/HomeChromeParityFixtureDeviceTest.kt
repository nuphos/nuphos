package ai.nuphos.android

import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PlansStore
import ai.nuphos.android.session.WhatsNew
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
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
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlin.math.abs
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
                        """{"runtimes":[{"id":"rt-1","provider":"claude-code","label":"Claude Code","status":"active","kind":"external"}]}"""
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
                }.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        }
    }

    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    private var selectedSession by mutableStateOf<String?>(null)

    private fun mount(startOnChats: Boolean = true, user: NuphosUser = NuphosUser.preview, dark: Boolean = this.dark, density: Float = compose.density.density) {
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
                    LocalDensity provides Density(density, LocalDensity.current.fontScale),
                ) {
                    NuphosTheme(darkTheme = dark) {
                        Box(Modifier.fillMaxSize()) {
                            HomeScreen(
                                user = user,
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
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-account").fetchSemanticsNodes().isNotEmpty() }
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
        val actions = compose.onNodeWithTag("home-actions-capsule", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val account = compose.onNodeWithTag("home-account").fetchSemanticsNode().boundsInRoot
        val accountAvatar = compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val runtimes = compose.onNodeWithTag("home-runtimes").fetchSemanticsNode().boundsInRoot

        // As iOS (#7238): Account top-left in a 44dp glass circle; no team title and no team switcher on Home.
        compose.onNodeWithTag("home-workspace-picker").assertDoesNotExist()
        compose.onNodeWithTag("home-team-title", useUnmergedTree = true).assertDoesNotExist()
        compose.onAllNodes(hasText(team.name), useUnmergedTree = true).assertCountEquals(0)
        assertEquals("Account circle width == 44dp", HomeChromeMetrics.ACCOUNT_CIRCLE_SIZE.toFloat(), dp(account.width), 0.75f)
        assertEquals("Account circle height == 44dp", HomeChromeMetrics.ACCOUNT_CIRCLE_SIZE.toFloat(), dp(account.height), 0.75f)
        assertEquals("Account avatar == 24dp", HomeChromeMetrics.ACCOUNT_AVATAR_SIZE.toFloat(), dp(accountAvatar.width), 0.75f)

        // + and monitor in one 44dp glass capsule, each a 44dp square so its pressed state is a full circle.
        assertEquals("Actions capsule height == 44dp", HomeChromeMetrics.ACTION_ITEM_HEIGHT.toFloat(), dp(actions.height), 0.75f)
        assertEquals("Actions capsule width == 88dp", (2 * HomeChromeMetrics.ACTION_ITEM_WIDTH).toFloat(), dp(actions.width), 1f)
        for (tag in listOf("home-create", "home-runtimes")) {
            val item = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot
            assertEquals("$tag width == 44dp", HomeChromeMetrics.ACTION_ITEM_WIDTH.toFloat(), dp(item.width), 0.75f)
            assertEquals("$tag height == 44dp", HomeChromeMetrics.ACTION_ITEM_HEIGHT.toFloat(), dp(item.height), 0.75f)
        }
        assertEquals("Monitor ends the capsule", 0f, dp(actions.right - runtimes.right), 1f)

        // Symmetric 16dp outer margins and vertical alignment.
        assertEquals("16dp leading margin", HomeChromeMetrics.TOP_BAR_HORIZONTAL_MARGIN.toFloat(), dp(account.left - root.left), 1.5f)
        assertEquals("16dp trailing margin", HomeChromeMetrics.TOP_BAR_HORIZONTAL_MARGIN.toFloat(), dp(root.right - actions.right), 1.5f)
        assertEquals("Account and actions vertically aligned", account.center.y, actions.center.y, compose.density.density)

        // Floating tab capsule: 360 x 60dp, or the screen less 12dp each side, centred, four equal tabs.
        val barWidth = minOf(HomeChromeMetrics.TAB_BAR_WIDTH.toFloat(), dp(root.width) - 2 * HomeChromeMetrics.TAB_BAR_MARGIN)
        assertEquals("Tab capsule width", barWidth, dp(bar.width), 0.75f)
        assertEquals("Tab capsule height == 60dp", HomeChromeMetrics.TAB_BAR_HEIGHT.toFloat(), dp(bar.height), 0.75f)
        assertEquals("Tab capsule centred", root.center.x, bar.center.x, compose.density.density)
        val tabWidth = (barWidth - 2 * HomeChromeMetrics.TAB_BAR_PADDING) / 4
        for (route in listOf("chats", "agent", "inbox", "boards")) {
            val tab = compose.onNodeWithTag("home-tab-$route").fetchSemanticsNode().boundsInRoot
            assertEquals("$route tab width", tabWidth, dp(tab.width), 0.75f)
            assertEquals("$route tab inset 4dp", HomeChromeMetrics.TAB_BAR_PADDING.toFloat(), dp(tab.top - bar.top), 0.75f)
        }
        val botsLabel = compose.onNode(
            hasAnyAncestor(hasTestTag("home-tab-chats")) and hasText(app.getString(R.string.shell_page_bots)),
            useUnmergedTree = true,
        )
        assertEquals(10.sp, botsLabel.textStyle().fontSize)
        compose.onNodeWithTag("home-tab-chats").assertIsSelected()

        capture("bots")

        // Verify top bar stays consistent across Tasks and Inbox.
        compose.onNodeWithTag("home-tab-agent").performClick()
        compose.onNodeWithTag("home-tab-agent").assertIsSelected()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Review accessibility").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("home-team-title", useUnmergedTree = true).assertDoesNotExist()
        capture("tasks")

        compose.onNodeWithTag("home-tab-inbox").performClick()
        compose.onNodeWithTag("home-tab-inbox").assertIsSelected()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Ship the release after checks pass?").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("home-team-title", useUnmergedTree = true).assertDoesNotExist()
        capture("inbox")

        // The sheet opens over the Home chrome.
        compose.onNodeWithText("Ship the release after checks pass?").performClick()
        compose.onNodeWithTag("decision-sheet").assertIsDisplayed()
        compose.onNodeWithContentDescription("Close question").performClick()
        compose.onNodeWithTag("home-account").assertIsDisplayed()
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

    /** The avatar and Account's What's New row share one dot, which opening the list clears. Nuphos Cloud only. */
    @Test fun whatsNewDotLeadsFromTheAvatarToTheListAndSelfHostedHasNone() {
        val preferences = app.getSharedPreferences("home-chrome-whats-new", Context.MODE_PRIVATE).also { it.edit().clear().commit() }
        val feed = listOf("Share a Bot with your team", "Boards your whole team can edit", "Talk to a Bot").joinToString(",", """{"version":1,"entries":[""", "]}") {
            val slug = it.lowercase().replace(' ', '-')
            """{"slug":"$slug","title":"$it","summary":"What changed, on which apps, and how to try it.","date":"2026-12-20","url":"https://nuphos.ai/changelog/$slug"}"""
        }
        val field = NuphosApplication::class.java.getDeclaredField("whatsNew\$delegate").also { it.isAccessible = true }
        val saved = field.get(app)
        var downloads = 0
        val store = WhatsNew(preferences, { "" }, download = { downloads++; feed })
        field.set(app, lazyOf(store))
        try {
            compose.runOnIdle { state(auth, "serverOrigin").value = "https://nuphos.example.com" }
            mount()
            compose.waitForIdle()
            assertEquals("a self-hosted account never asks nuphos.ai for news", 0, downloads)
            compose.onNodeWithTag("home-account-unread").assertDoesNotExist()

            compose.runOnIdle { state(auth, "serverOrigin").value = BackendOrigin.DEFAULT }
            val announced = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, app.getString(R.string.home_toolbar_account_new))
            compose.waitUntil(8_000) { store.unread }
            compose.onNodeWithTag("home-account").assert(announced)
            compose.onNodeWithTag("home-account-unread").assertIsDisplayed()
            capture("whats-new-home")

            compose.runOnIdle { state(auth, "serverOrigin").value = "https://nuphos.example.com" }
            compose.onNodeWithTag("home-account-unread").assertDoesNotExist()
            compose.onNodeWithTag("home-account").performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithTag("account-sheet-title").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("account-whats-new").assertDoesNotExist()

            compose.runOnIdle { state(auth, "serverOrigin").value = BackendOrigin.DEFAULT }
            compose.onNodeWithTag("account-whats-new").assertIsDisplayed()
            capture("whats-new-account")
            compose.onNodeWithTag("account-whats-new").performClick()
            compose.waitUntil(8_000) { !store.unread }
            compose.onAllNodesWithTag("whats-new-row").assertCountEquals(3)
            capture("whats-new-list")
            compose.onNodeWithTag("home-account-unread").assertDoesNotExist()
        } finally {
            field.set(app, saved)
        }
    }

    private fun assertDotStandsApartFromAPicture(picture: Int, dark: Boolean) {
        // One name per picture: the image loader keeps what it read under the same address.
        val file = File(app.cacheDir, "whats-new-avatar-${Integer.toHexString(picture)}.png")
        val bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888).apply { eraseColor(picture) }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val feed = """{"version":1,"entries":[{"slug":"a","title":"A","summary":"","date":"2026-12-20","url":"https://nuphos.ai/changelog/a"}]}"""
        val preferences = app.getSharedPreferences("home-chrome-whats-new", Context.MODE_PRIVATE).also { it.edit().clear().commit() }
        val field = NuphosApplication::class.java.getDeclaredField("whatsNew\$delegate").also { it.isAccessible = true }
        val saved = field.get(app)
        field.set(app, lazyOf(WhatsNew(preferences, { "" }, download = { feed })))
        try {
            // At 1 pixel per dp the 2dp gap is lost in whole-pixel layout, so a coarser screen draws at 2.
            val density = maxOf(2f, compose.density.density)
            fun dp(px: Float) = px / density
            mount(user = NuphosUser.preview.copy(avatarURL = "file://$file"), dark = dark, density = density)
            compose.waitUntil(8_000) {
                val pixels = compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).captureToImage().toPixelMap()
                pixels[pixels.width / 2, pixels.height / 2].toArgb() == picture
            }
            val account = compose.onNodeWithTag("home-account").fetchSemanticsNode().boundsInRoot
            val avatar = compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
            val dot = compose.onNodeWithTag("home-account-unread", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
            val diagonal = 0.7071f
            assertEquals("The dot is on the avatar's right edge", dp(avatar.width / 2 * diagonal), dp(dot.center.x - avatar.center.x), 0.75f)
            assertEquals("The dot is on the avatar's top edge", dp(avatar.width / 2 * diagonal), dp(avatar.center.y - dot.center.y), 0.75f)
            // From the dot's centre towards the avatar's: ink, then the button through the gap, then the picture.
            val pixels = compose.onNodeWithTag("home-account").captureToImage().toPixelMap()
            fun towardsAvatar(distance: Float) = (distance * density * diagonal).let {
                pixels[(dot.center.x - account.left - it).toInt(), (dot.center.y - account.top + it).toInt()].toArgb()
            }
            // Between the 1dp rim and the avatar, whatever its size.
            val button = pixels[pixels.width / 2, (density * 2.5f).toInt()].toArgb()
            assertTrue("The dot differs from the button", towardsAvatar(0f) != button)
            // On a narrow screen the actions beside it shade the dot by a level or two.
            val shade = listOf(16, 8, 0).maxOf { abs((towardsAvatar(0f) shr it and 0xFF) - (towardsAvatar(-4.5f) shr it and 0xFF)) }
            assertTrue("The button does not clip the dot: a colour channel differs by $shade", shade <= 4)
            assertEquals("The button shows through the gap", button, towardsAvatar(6.35f))
            assertEquals("The picture starts after the gap", picture, towardsAvatar(9f))
            val shot = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
            val name = "whats-new-home-${if (picture == DARK_PICTURE) "dark" else "light"}-picture-in-${if (dark) "dark" else "light"}.png"
            listOfNotNull(app.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
                .forEach { dir -> File(dir, name).outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
            shot.recycle()
        } finally {
            field.set(app, saved)
            file.delete()
        }
    }

    @Test fun whatsNewDotStandsApartFromADarkPictureInLight() = assertDotStandsApartFromAPicture(DARK_PICTURE, dark = false)

    @Test fun whatsNewDotStandsApartFromALightPictureInLight() = assertDotStandsApartFromAPicture(LIGHT_PICTURE, dark = false)

    @Test fun whatsNewDotStandsApartFromADarkPictureInDark() = assertDotStandsApartFromAPicture(DARK_PICTURE, dark = true)

    @Test fun whatsNewDotStandsApartFromALightPictureInDark() = assertDotStandsApartFromAPicture(LIGHT_PICTURE, dark = true)

    private companion object {
        // Colours no surface behind the avatar has, so the wait ends only once the picture is drawn.
        const val DARK_PICTURE = 0xFF102030.toInt()
        const val LIGHT_PICTURE = 0xFFE0E8F0.toInt()
    }
}
