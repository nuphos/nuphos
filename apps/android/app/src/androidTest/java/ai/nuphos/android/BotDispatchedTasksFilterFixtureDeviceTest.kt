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
import ai.nuphos.android.ui.home.HomeScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import android.content.Context
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.time.Instant
import java.time.temporal.ChronoUnit
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Regression test for #6551: Bots and Bot-dispatched threads at any ancestor depth must stay
 * hidden from the Tasks list while human-started Tasks remain visible.
 */
@RunWith(AndroidJUnit4::class)
class BotDispatchedTasksFilterFixtureDeviceTest {
    private val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val team = Team("507f1f77bcf86cd799439011", "Filter workspace", role = "ADMINISTRATOR", isOwner = true)
    private val token = "bot-dispatched-filter-no-credentials"

    private lateinit var app: NuphosApplication
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var savedAuth: AuthSession
    private var savedAccess: Any? = null
    private var savedLastTeam: String? = null
    private var savedHasChats = false
    private val originals = mutableMapOf<String, OkHttpClient>()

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
            prefs.edit().putBoolean("nuphos.home.hasChats", false).commit()
            inst.runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                AiAccess.activate(token)
                AiAccess.grant(token)
                auth = AuthSession(app, app.tokenStore)
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
                state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            }
            val now = Instant.now()
            val t1 = now.minus(10, ChronoUnit.MINUTES).toString()
            val t2 = now.minus(20, ChronoUnit.MINUTES).toString()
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
                        """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("bots") == "true" ->
                        """{"conversations":[{"sessionId":"bot-root-1","teamId":"${team.id}","title":"Trip planner","isOwner":true,"avatar":"05","agentRuntime":"claude-code"}],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("pendingDecision") == "true" ->
                        """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" && request.url.queryParameter("sort") == "archived" ->
                        """{"conversations":[],"hasMore":false}"""
                    path == "/agent/conversations" ->
                        """{"conversations":[
                            {"sessionId":"task-human-1","teamId":"${team.id}","title":"Human started task","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$t1","unread":false,"activitySeq":2,"readSeq":2},
                            {"sessionId":"bot-root-1","teamId":"${team.id}","title":"Trip planner","isOwner":true,"avatar":"05","agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$t2","unread":true,"activitySeq":4,"readSeq":1},
                            {"sessionId":"bot-child-1","teamId":"${team.id}","parentSessionId":"bot-root-1","title":"Search Lisbon flights","isOwner":true,"agentRuntime":"claude-code","runtimeLabel":"Claude Code","lastActiveAt":"$t2","unread":true,"activitySeq":4,"readSeq":1},
                            {"sessionId":"bot-grandchild-1","teamId":"${team.id}","parentSessionId":"bot-child-1","title":"Compare hotel rates","isOwner":true,"agentRuntime":"codex","runtimeLabel":"Codex","lastActiveAt":"$t2","unread":true,"activitySeq":3,"readSeq":1}
                        ],"hasMore":false}"""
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

    @Test fun hidesBotsAndBotDispatchedThreadsAtAnyDepthFromTasksList() {
        compose.runOnIdle {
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
                    NuphosTheme(darkTheme = false) {
                        Box(Modifier.fillMaxSize()) {
                            HomeScreen(
                                user = NuphosUser.preview,
                                nav = rememberNavController(),
                                startOnChats = false,
                            )
                        }
                    }
                }
            }
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-tab-agent").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-tab-agent").performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("conversation-row:task-human-1").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("conversation-row:task-human-1").assertIsDisplayed()
        compose.onNodeWithTag("conversation-row:bot-child-1").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-grandchild-1").assertDoesNotExist()
        compose.onNodeWithTag("conversation-row:bot-root-1").assertDoesNotExist()
    }
}
