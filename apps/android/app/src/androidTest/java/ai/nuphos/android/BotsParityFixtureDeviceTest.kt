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
import ai.nuphos.android.ui.chats.PinShelfMetrics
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.sp
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Verifies Android Bots tab UI parity with iOS (`AgentPage.swift`, `PinShelf.swift`,
 * `BotConversationPreview.swift`, `ConversationRow.swift`):
 * - `PinBubble` text/attachment/typing bubbles & `mine` suppression
 * - `12sp` pinned Bot labels without mid-word truncation
 * - Pull-to-refresh on both populated list and empty state
 * - Uniform 2-line preview height on empty-message Bot rows
 * - Empty state on `Theme.canvas`
 */
@RunWith(AndroidJUnit4::class)
class BotsParityFixtureDeviceTest {
    private val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val team = Team("64b5f1c2e4b0a1d2c3e4f5a6", "Preview workspace", role = "ADMINISTRATOR", isOwner = true)
    private val token = "bots-parity-no-credentials"

    private lateinit var app: NuphosApplication
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var savedAuth: AuthSession
    private var savedAccess: Any? = null
    private var savedLastTeam: String? = null
    private var savedHasChats = false
    private val originals = mutableMapOf<String, OkHttpClient>()

    @Volatile private var emptyWorkspace = false
    @Volatile private var typingPinnedBot = false
    private val channelRequests = AtomicInteger(0)

    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>

    private fun botsJson(): String {
        if (emptyWorkspace) return """{"conversations":[],"hasMore":false}"""
        val now = Instant.now()
        val t5m = now.minus(5, ChronoUnit.MINUTES).toString()
        val t12m = now.minus(12, ChronoUnit.MINUTES).toString()
        val t15m = now.minus(15, ChronoUnit.MINUTES).toString()
        val t18m = now.minus(18, ChronoUnit.MINUTES).toString()
        val t25m = now.minus(25, ChronoUnit.MINUTES).toString()
        val t2h = now.minus(2, ChronoUnit.HOURS).toString()
        val t1d = now.minus(1, ChronoUnit.DAYS).toString()
        val designState = if (typingPinnedBot) ""","runtimeState":{"state":"active","channelIds":["chat-design"]}""" else ""
        return """{"conversations":[
            {"sessionId":"bot-release","teamId":"${team.id}","title":"release-planning","isOwner":true,"avatar":"01-vermeer-girl","avatarBackground":"sky","agentRuntime":"claude-code","lastActiveAt":"$t5m"},
            {"sessionId":"bot-design","teamId":"${team.id}","title":"design-review","isOwner":true,"avatar":"07-ada","avatarBackground":"peach","agentRuntime":"codex","lastActiveAt":"$t12m"$designState},
            {"sessionId":"bot-triage","teamId":"${team.id}","title":"incident-triage","isOwner":true,"avatar":"09-frida","avatarBackground":"mint","agentRuntime":"claude-code","lastActiveAt":"$t15m"},
            {"sessionId":"bot-ops","teamId":"${team.id}","title":"Platform Ops","isOwner":true,"avatar":"02-leonardo","avatarBackground":"sand","agentRuntime":"grok","lastActiveAt":"$t25m"},
            {"sessionId":"bot-sec","teamId":"${team.id}","title":"Security Auditor","isOwner":true,"avatar":"05-rembrandt","avatarBackground":"lilac","agentRuntime":"claude-code","lastActiveAt":"$t18m"},
            {"sessionId":"bot-empty","teamId":"${team.id}","title":"Release Notes","isOwner":true,"avatar":"08-socrates","avatarBackground":"sage","agentRuntime":"codex","lastActiveAt":"$t2h"},
            {"sessionId":"bot-infra","teamId":"${team.id}","title":"Infra Helper","isOwner":true,"avatar":"10-van-gogh","avatarBackground":"slate","agentRuntime":"codex","lastActiveAt":"$t1d"}
        ],"hasMore":false}"""
    }

    private fun channelsJson(): String {
        if (emptyWorkspace) return """{"conversations":[],"hasMore":false}"""
        val now = Instant.now()
        val t5m = now.minus(5, ChronoUnit.MINUTES).toString()
        val t12m = now.minus(12, ChronoUnit.MINUTES).toString()
        val t15m = now.minus(15, ChronoUnit.MINUTES).toString()
        val t18m = now.minus(18, ChronoUnit.MINUTES).toString()
        val t25m = now.minus(25, ChronoUnit.MINUTES).toString()
        val t1d = now.minus(1, ChronoUnit.DAYS).toString()
        val t3d = now.minus(3, ChronoUnit.DAYS).toString()
        return """{"conversations":[
            {"sessionId":"chat-release","teamId":"${team.id}","title":"release-planning","kind":"channel","lastActiveAt":"$t5m","activitySeq":4,"readSeq":1,"unread":true,"faces":[{"id":"bot-release","name":"release-planning","agent":{"avatar":"01-vermeer-girl","avatarBackground":"sky","provider":"claude-code"}}],"lastMessage":{"text":"The release checklist is ready. Please review the API changes.","mine":false}},
            {"sessionId":"chat-design","teamId":"${team.id}","title":"design-review","kind":"channel","lastActiveAt":"$t12m","activitySeq":2,"readSeq":2,"unread":false,"faces":[{"id":"bot-design","name":"design-review","agent":{"avatar":"07-ada","avatarBackground":"peach","provider":"codex"}}],"lastMessage":{"text":"Specs updated for mobile.","mine":false}},
            {"sessionId":"chat-triage","teamId":"${team.id}","title":"incident-triage","kind":"channel","lastActiveAt":"$t15m","activitySeq":3,"readSeq":1,"unread":true,"faces":[{"id":"bot-triage","name":"incident-triage","agent":{"avatar":"09-frida","avatarBackground":"mint","provider":"claude-code"}}],"lastMessage":{"text":"","mine":false}},
            {"sessionId":"chat-ops","teamId":"${team.id}","title":"Platform Ops","kind":"channel","lastActiveAt":"$t25m","activitySeq":5,"readSeq":2,"unread":true,"faces":[{"id":"bot-ops","name":"Platform Ops","agent":{"avatar":"02-leonardo","avatarBackground":"sand","provider":"grok"}}],"lastMessage":{"text":"My own latest note","mine":true}},
            {"sessionId":"chat-sec","teamId":"${team.id}","title":"Security Auditor","kind":"channel","lastActiveAt":"$t18m","activitySeq":4,"readSeq":1,"unread":true,"faces":[{"id":"bot-sec","name":"Security Auditor","agent":{"avatar":"05-rembrandt","avatarBackground":"lilac","provider":"claude-code"}}],"lastMessage":{"text":"Rotated staging API keys and verified all webhook signatures across three clusters.","mine":false}},
            {"sessionId":"chat-infra","teamId":"${team.id}","title":"Infra Helper","kind":"channel","lastActiveAt":"$t1d","activitySeq":2,"readSeq":2,"unread":false,"faces":[{"id":"bot-infra","name":"Infra Helper","agent":{"avatar":"10-van-gogh","avatarBackground":"slate","provider":"codex"}}],"lastMessage":{"text":"All clusters are green.","mine":false}},
            {"sessionId":"chat-group","teamId":"${team.id}","title":"Launch Crew","kind":"channel","group":true,"lastActiveAt":"$t3d","activitySeq":2,"readSeq":2,"unread":false,"faces":[{"id":"p1","name":"Diana"},{"id":"p2","name":"Bruce"}],"lastMessage":{"text":"Ready for the rollout at 14:00 UTC.","from":"Diana","mine":false}}
        ],"hasMore":false}"""
    }

    private fun favoritesJson(): String {
        if (emptyWorkspace) return """{"entries":[],"revision":0}"""
        return """{"revision":1,"entries":[
            {"label":"release-planning","href":"/teams/${team.id}/agent/chat-release"},
            {"label":"design-review","href":"/teams/${team.id}/agent/chat-design"},
            {"label":"incident-triage","href":"/teams/${team.id}/agent/chat-triage"},
            {"label":"Platform Ops","href":"/teams/${team.id}/agent/chat-ops"}
        ]}"""
    }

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
                    path == "/teams/${team.id}/favorites" -> favoritesJson()
                    path == "/agent/credential-options" -> "{}"
                    path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" && request.url.queryParameter("scope") == "mine" -> {
                        channelRequests.incrementAndGet()
                        channelsJson()
                    }
                    path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" -> """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("bots") == "true" -> botsJson()
                    path == "/agent/conversations" && request.url.queryParameter("pendingDecision") == "true" -> """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("sort") == "archived" -> """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" -> botsJson()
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
                                startOnChats = true,
                            )
                        }
                    }
                }
            }
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-tab-chats").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-tab-chats").performClick()
    }

    private fun dp(px: Float) = px / compose.density.density

    private fun SemanticsNodeInteraction.textLayout(): TextLayoutResult = mutableListOf<TextLayoutResult>().also { results ->
        fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!.invoke(results)
    }.single()

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(400)
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        try {
            File(dir, "wave1b-$name-${if (dark) "dark" else "light"}.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun botsListMatchesIosBubblesLabelsRowPitchAndPullToRefresh() {
        emptyWorkspace = false
        typingPinnedBot = false
        channelRequests.set(0)
        mount()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("pinned-bot:chat-release").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("chat-row:bot-empty").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("pin-bubble:chat-release").fetchSemanticsNodes().isNotEmpty() }

        capture("bots-list")

        // 1. PinBubble visibility matches iOS: unread non-mine + attachment show; read + mine hidden.
        compose.onNodeWithTag("pin-bubble:chat-release").assertIsDisplayed()
        compose.onNodeWithTag("pin-bubble:chat-triage").assertIsDisplayed()
        compose.onNodeWithText("Attachment", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("pin-bubble:chat-design").assertDoesNotExist()
        compose.onNodeWithTag("pin-bubble:chat-ops").assertDoesNotExist()

        // 2. Pinned Bot label typography (12sp IosText.caption) & clean hyphen break (no mid-word "release-plannin/g").
        val releaseLabel = compose.onNodeWithTag("pinned-bot-label:chat-release", useUnmergedTree = true).textLayout()
        assertEquals(12.sp, releaseLabel.layoutInput.style.fontSize)
        assertEquals("release-planning wraps onto 2 lines", 2, releaseLabel.lineCount)
        val raw = releaseLabel.layoutInput.text.text
        val line1 = raw.substring(releaseLabel.getLineStart(0), releaseLabel.getLineEnd(0, visibleEnd = true)).replace("\u200B", "")
        val line2 = raw.substring(releaseLabel.getLineStart(1), releaseLabel.getLineEnd(1, visibleEnd = true)).replace("\u200B", "")
        assertEquals("Line 1 breaks at the hyphen, not mid-word", "release-", line1)
        assertEquals("Line 2 holds the full second word", "planning", line2)
        assertFalse("release-planning should not overflow", releaseLabel.hasVisualOverflow)

        // Shelf tile width and bubble slot height match iOS PinShelf metrics.
        val tileBounds = compose.onNodeWithTag("pinned-bot:chat-release").fetchSemanticsNode().boundsInRoot
        assertEquals(PinShelfMetrics.TILE_WIDTH, dp(tileBounds.width), 1.0f)
        assertTrue("Tile height reserves 22dp lane + 100dp body", dp(tileBounds.height) >= PinShelfMetrics.TILE_BODY_HEIGHT + PinShelfMetrics.LANE - 1f)
        val bubbleBounds = compose.onNodeWithTag("pin-bubble:chat-release").fetchSemanticsNode().boundsInRoot
        assertEquals(PinShelfMetrics.LANE + PinShelfMetrics.OVERLAP, dp(bubbleBounds.height), 1.0f)

        // 3. Empty-message Bot row keeps exact same height as 2-line and 1-line rows (no vertical collapse).
        val twoLineHeight = dp(compose.onNodeWithTag("chat-row:chat-sec").fetchSemanticsNode().boundsInRoot.height)
        val emptyRowHeight = dp(compose.onNodeWithTag("chat-row:bot-empty").fetchSemanticsNode().boundsInRoot.height)
        val shortRowHeight = dp(compose.onNodeWithTag("chat-row:chat-infra").fetchSemanticsNode().boundsInRoot.height)
        assertEquals("Empty-message row height matches 2-line row height", twoLineHeight, emptyRowHeight, 1.5f)
        assertEquals("Short-message row height matches 2-line row height", twoLineHeight, shortRowHeight, 1.5f)

        // 4. Pull-to-refresh triggers a channels reload on the populated Bots list.
        val beforeRefresh = channelRequests.get()
        compose.onNodeWithTag("chats-refresh").performTouchInput {
            swipeDown(startY = height * 0.25f, endY = height * 0.9f, durationMillis = 600)
        }
        compose.waitUntil(8_000) { channelRequests.get() > beforeRefresh }
        compose.waitUntil(8_000) { !agent.isRefreshing }
    }

    @Test fun typingPinnedBotShowsTypingBubble() {
        emptyWorkspace = false
        typingPinnedBot = true
        mount()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("pin-bubble:chat-design").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("pin-bubble:chat-design").assertIsDisplayed()
        capture("bots-typing")
    }

    @Test fun botsEmptyStateMatchesIosAndSupportsPullToRefresh() {
        emptyWorkspace = true
        typingPinnedBot = false
        channelRequests.set(0)
        mount()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("bots.empty").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("No Bots yet").assertIsDisplayed()
        compose.onNodeWithText("A Bot is a teammate you chat with and hand work to. Tap + to make your first one.").assertIsDisplayed()

        capture("bots-empty")

        // Empty state still accepts pull-to-refresh just like iOS & Android Tasks.
        val beforeRefresh = channelRequests.get()
        compose.onNodeWithTag("chats-refresh").performTouchInput {
            swipeDown(startY = height * 0.2f, endY = height * 0.9f, durationMillis = 600)
        }
        compose.waitUntil(8_000) { channelRequests.get() > beforeRefresh }
        compose.waitUntil(8_000) { !agent.isRefreshing }
    }
}
