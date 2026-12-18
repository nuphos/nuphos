package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.click
import androidx.compose.ui.text.TextLayoutResult
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.NuphosWeb
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.PlansStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalPlansStore
import ai.nuphos.android.ui.chat.rememberLinkHandler
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.plans.PlanDetailScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * Verifies plan link routing and request-path validation flows against a local loopback server on
 * the emulator, never touching production.
 */
@RunWith(AndroidJUnit4::class)
class RequestPathFlowDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app get() = inst.targetContext.applicationContext as NuphosApplication
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val validPlan get() = "${NuphosWeb.SITE_URL}/teams/${team.id}/plans/plan-1"
    private val extraSegmentPlan get() = "${NuphosWeb.SITE_URL}/teams/${team.id}/plans/plan-1/extra"
    private val encodedSegmentPlan get() = "${NuphosWeb.SITE_URL}/teams/${team.id}/plans/..%5C..%5Cauth%5Cme"
    private val opened = CopyOnWriteArrayList<String>()
    private val requests = CopyOnWriteArrayList<String>()

    private lateinit var server: ServerSocket
    private lateinit var origin: String
    private lateinit var token: String
    private var store: AgentStore? = null
    private var plans: PlansStore? = null
    private var auth: AuthSession? = null
    private var tokens: TokenStore? = null
    private var savedAccess: Any? = null

    @Suppress("UNCHECKED_CAST")
    private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun post(id: Int, text: String) =
        """{"id":"p$id","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"agent-ops","displayName":"Release ops"},"sentAt":"2026-12-18T02:0$id:00Z","sourceSessionId":"agent-ops"},"parts":[{"type":"text","text":"$text"}]}"""

    private fun detail(): String {
        val posts = listOf(
            post(1, "Follow [the valid plan]($validPlan) for this rollout."),
            post(2, "Skip [the extra segment link]($extraSegmentPlan) here."),
            post(3, "Skip [the encoded segment link]($encodedSegmentPlan) here."),
        ).joinToString(",")
        return """{"kind":"channel","title":"chat-a","transcriptUpdatedAt":"t3","messageCount":3,"activitySeq":3,"messages":[$posts]}"""
    }

    private fun readLine(input: InputStream): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val byte = input.read()
            if (byte < 0) return if (out.size() == 0) null else out.toString()
            if (byte == '\n'.code) return out.toString().trimEnd('\r')
            out.write(byte)
        }
    }

    private fun answer(method: String, path: String): Pair<Int, String> = when {
        method == "GET" && path == "agent/conversations/chat-a" -> 200 to detail()
        method == "GET" && path == "agent/conversations/agent-ops" ->
            200 to """{"sessionId":"agent-ops","title":"Release ops","isOwner":true,"messages":[]}"""
        method == "GET" && path == "agent/conversations/chat-a/agents" ->
            200 to """{"agents":[{"sessionId":"agent-ops","title":"Release ops"}]}"""
        method == "GET" && path == "agent/conversations" ->
            200 to """{"conversations":[],"hasMore":false}"""
        method == "POST" && path == "agent/conversations/chat-a/read" ->
            200 to """{"activitySeq":3,"readSeq":3,"unread":false}"""
        method == "GET" && path == "agent/plans/plan-1" ->
            200 to """{"plan":{"id":"plan-1","teamId":"${team.id}","number":42,"title":"Rollout checklist","overview":"Verify path formatting.","status":"completed","steps":[]}}"""
        (method == "PUT" || method == "DELETE") && path.startsWith("agent/conversations/chat-a/messages/m1/reactions/") ->
            200 to """{"ok":true}"""
        method == "POST" && path == "agent/conversations/chat-a/messages/m1/feedback" ->
            200 to """{"ok":true}"""
        method == "DELETE" && path == "agent/conversations/chat-a/queue/q1" ->
            200 to """{"ok":true,"text":"Queued follow-up"}"""
        method == "GET" && path == "teams/${team.id}/connectors" ->
            200 to """{"connectors":[{"id":"conn-1","name":"Fixture"}]}"""
        method == "POST" && path == "teams/${team.id}/connectors/github/oauth/start" ->
            200 to """{"url":"https://example.test/oauth"}"""
        method == "GET" && path == "auth/sessions" ->
            200 to """{"sessions":[{"id":"6650c0ffee00000000000001","current":true,"client":"nuphos-android/1.56.0"}]}"""
        else -> 200 to "{}"
    }

    @Before fun before() {
        server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        origin = "http://127.0.0.1:${server.localPort}"
        assertTrue("never production", origin != BackendOrigin.DEFAULT)
        token = "path-flow-${UUID.randomUUID().toString().take(8)}"
        BackendOrigin.bind(token, origin)

        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) {
                    socket.use { client ->
                        val input = BufferedInputStream(client.getInputStream())
                        val line = readLine(input) ?: return@use
                        var length = 0
                        while (true) {
                            val header = readLine(input) ?: break
                            if (header.isEmpty()) break
                            if (header.startsWith("Content-Length:", ignoreCase = true)) {
                                length = header.substringAfter(":").trim().toIntOrNull() ?: 0
                            }
                        }
                        if (length > 0) DataInputStream(input).readFully(ByteArray(length))
                        val method = line.substringBefore(" ")
                        val target = line.split(" ").getOrElse(1) { "/" }
                        val path = target.substringBefore("?").trimStart('/')
                        requests += "$method $path"
                        val (status, answer) = answer(method, path)
                        val bytes = answer.toByteArray()
                        client.getOutputStream().apply {
                            write("HTTP/1.1 $status OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            write(bytes)
                            flush()
                        }
                    }
                }
            }
        }
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) =
                super.getSharedPreferences("request_path_flow_$name", mode)
        }
        val tokenStore = TokenStore(authContext).also { tokens = it }
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokenStore).also { it.signOut() }
            AiAccess.activate(token); AiAccess.grant(token)
        }
    }

    @After fun after() {
        try { server.close() } catch (_: Exception) {}
        inst.runOnMainSync {
            app.conversationLinks.clear()
            store?.disposeForConsent()
            auth?.signOut()
            access().value = savedAccess
        }
        tokens?.clear()
    }

    private fun renderChat() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) =
                super.getSharedPreferences("request-path-flow-fixture", mode)
        }
        inst.runOnMainSync {
            store = AgentStore(token, context).also { it.acceptMemberships(listOf(team), team.id) }
            plans = PlansStore(token)
            app.conversationLinks.clear()
        }
        val activeStore = checkNotNull(store)
        val activePlans = checkNotNull(plans)
        val activeAuth = checkNotNull(auth)
        val browser = object : UriHandler { override fun openUri(uri: String) { opened += uri } }
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(
                    LocalAgentStore provides activeStore,
                    LocalPlansStore provides activePlans,
                    LocalAuthSession provides activeAuth,
                    LocalUriHandler provides browser,
                ) {
                    val nav = rememberNavController()
                    NavHost(nav, startDestination = "channel/chat-a") {
                        composable("channel/{id}") { entry ->
                            ChannelScreen(
                                entry.arguments!!.getString("id")!!,
                                onBack = { fail("The chat closed itself") },
                                onLink = rememberLinkHandler(nav),
                            )
                        }
                        composable("plan/{id}") { entry ->
                            PlanDetailScreen(
                                planId = entry.arguments!!.getString("id").orEmpty(),
                                nav = nav,
                                teamId = activeStore.selectedTeam?.id,
                            )
                        }
                    }
                }
            }
        }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("the valid plan", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun tap(link: String) {
        val node = compose.onNodeWithText(link, substring = true, useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val layout = layouts.single()
        val glyph = layout.getBoundingBox(layout.layoutInput.text.text.indexOf(link) + 1)
        node.performTouchInput { click(Offset(glyph.center.x, glyph.center.y)) }
        compose.waitForIdle()
    }

    @Test fun validPlanLinkOpensPlanDetailOverLoopback() {
        renderChat()
        tap("the valid plan")
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Rollout checklist").fetchSemanticsNodes().isNotEmpty()
        }
        assertTrue(opened.isEmpty())
        assertTrue("Expected GET agent/plans/plan-1 in $requests", "GET agent/plans/plan-1" in requests)
    }

    @Test fun malformedPlanLinksDoNotRouteToPlanScreen() {
        renderChat()
        tap("the extra segment link")
        tap("the encoded segment link")
        compose.runOnIdle {
            assertEquals(listOf(extraSegmentPlan, encodedSegmentPlan), opened.toList())
        }
        assertTrue(
            "Malformed links should stay off the plan screen: $requests",
            requests.none { it.contains("agent/plans/") || it.contains("auth/me") },
        )
    }

    @Test fun messageActionsConnectorsAndSignInSessionsWorkAndRejectInvalidPaths() = runBlocking<Unit> {
        AgentChatApi.setReaction(token, team.id, "chat-a", "m1", "\uD83D\uDC4D", add = true)
        AgentChatApi.setReaction(token, team.id, "chat-a", "m1", "\uD83D\uDC4D", add = false)
        AgentChatApi.feedback(token, team.id, "chat-a", "m1", rating = "up", comment = "Clear")
        val recalled = AgentChatApi.unqueue(token, team.id, "chat-a", "q1")
        assertEquals("Queued follow-up", recalled.text)

        val connectors = ConnectorApi(token).request("GET", team.id, "connectors", null, emptyMap())
        assertEquals("conn-1", connectors["connectors"]?.arrayValue?.firstOrNull()?.get("id")?.stringValue)
        val oauth = ConnectorApi(token).request("POST", team.id, "connectors/github/oauth/start", null, emptyMap())
        assertEquals("https://example.test/oauth", oauth["url"]?.stringValue)

        val sessions = AccountApi(token).signInSessions()
        assertEquals(1, sessions.size)
        assertEquals("6650c0ffee00000000000001", sessions.single().id)

        assertTrue(requests.any { it.startsWith("PUT agent/conversations/chat-a/messages/m1/reactions/") })
        assertTrue(requests.any { it.startsWith("DELETE agent/conversations/chat-a/messages/m1/reactions/") })
        assertTrue("POST agent/conversations/chat-a/messages/m1/feedback" in requests)
        assertTrue("DELETE agent/conversations/chat-a/queue/q1" in requests)
        assertTrue("GET teams/${team.id}/connectors" in requests)
        assertTrue("POST teams/${team.id}/connectors/github/oauth/start" in requests)
        assertTrue("GET auth/sessions" in requests)

        val beforeRejected = requests.size
        val rejected = listOf<suspend () -> Unit>(
            { AgentChatApi.setReaction(token, team.id, "chat-a", "../other", "\uD83D\uDC4D", add = true) },
            { AgentChatApi.feedback(token, team.id, "chat-a", "m1/extra", rating = "up") },
            { AgentChatApi.unqueue(token, team.id, "chat-a", "..") },
            { ConnectorApi(token).request("GET", "../other", "connectors", null, emptyMap()) },
            { ConnectorApi(token).request("GET", team.id, "connectors/../auth/me", null, emptyMap()) },
            { AccountApi(token).signOutSession("../other") },
            { AccountApi(token).removePasskey("../other", "123456") },
        )
        for (call in rejected) {
            val failed = runCatching { call() }.exceptionOrNull()
            assertTrue("Expected IllegalArgumentException, got $failed", failed is IllegalArgumentException)
        }
        assertEquals("Rejected calls must not reach loopback server", beforeRejected, requests.size)
    }
}
