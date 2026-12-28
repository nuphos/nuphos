package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * A Task's tool calls as iOS shows them (#6164): a finished turn folds into one "Worked for" line,
 * each call is one line with its elapsed time, and a call waiting for approval offers only
 * Approve once and Deny. Synthetic data only; `-e darkTheme true` captures the dark theme.
 */
@RunWith(AndroidJUnit4::class)
class TaskToolRowsFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val token = "synthetic-task-tool-rows"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private val answer = "The nightly build failed at the lint step: an unused import in the release script."
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val start = 1_794_131_700_000L
    private fun terminal(id: String, command: String, from: Long, to: Long?, state: String = "output-available", extra: String = "") =
        """{"type":"tool-terminal","toolCallId":"$id","state":"$state","startedAt":$from${to?.let { ",\"completedAt\":$it" } ?: ""},"input":{"command":"$command"}$extra}"""
    private val task = """{"sessionId":"task-tools","title":"Nightly build","isOwner":true,"canManage":true,"readOnly":false,
        "agentRuntime":"openab","canRespondToRun":true,"canCancelRun":true,"messages":[
        {"id":"u1","role":"user","parts":[{"type":"text","text":"Why did the nightly build fail?"}]},
        {"id":"a1","role":"assistant","parts":[
          {"type":"reasoning","text":"**Checking** the failed CI run first\nThen the lint config.","state":"done"},
          ${terminal("log", "gh run view 4242 --log-failed", start, start + 4_000)},
          {"type":"text","text":"The lint step failed; checking its config."},
          {"type":"reasoning","text":"Looking at the lint rules","state":"done"},
          ${terminal("read", "cat scripts/release.ts", start + 5_000, start + 6_000)},
          ${terminal("lint", "npm run lint", start + 150_000, start + 157_000)},
          {"type":"text","text":"$answer"}]},
        {"id":"u2","role":"user","parts":[{"type":"text","text":"Fix it and push."}]},
        {"id":"a2","role":"assistant","parts":[
          ${terminal("fix", "npm run lint -- --fix", start + 200_000, start + 206_000)},
          ${terminal("push", "git push origin fix/release-lint", start + 207_000, null, "approval-requested",
            ""","approval":{"id":"push-approval"},"authorization":{"decision":"ask","reason":"Pushes to a remote branch"}""")}]}],
        "runtimeState":{"schemaVersion":2,"epoch":"e","revision":1,"state":"awaiting-input","phase":"awaiting-input","label":"Waiting for approval",
          "actions":{"send":false,"reply":true,"steer":false,"cancel":true},"requests":[{"waitId":"w","toolCallId":"push"}]}}"""

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("task-tool-rows-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/task-tools") -> task
                path.endsWith("/agent/conversations/task-tools/queue") -> """{"messages":[]}"""
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agents") -> """{"agents":[]}"""
                path.endsWith("/agent/triggers") -> "[]"
                path.endsWith("/resources") -> """{"resources":[]}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("task_tool_rows_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync { savedAccess = access().value; auth = AuthSession(app, tokens); auth.restore() }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync { store = AgentStore(token, context); store.acceptMemberships(listOf(team), team.id) }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    @Test fun toolCallsFoldAndApproveAsOnIos() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ConversationScreen("task-tools", fresh = false, onBack = {}, nav = rememberNavController())
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText(answer).fetchSemanticsNodes().isNotEmpty() }

        // The finished turn is one "Worked for" line, its duration from the first call to the last.
        assertEquals(1, compose.onAllNodesWithTag("work-group").fetchSemanticsNodes().size)
        compose.onNodeWithText("Worked for 2m 37s").assertExists()
        compose.onNodeWithText("The lint step failed; checking its config.").assertDoesNotExist()
        compose.onNodeWithText("Checking the failed CI run first", substring = true).assertDoesNotExist()

        // The waiting run is open by itself: the latest call's label, the count, and only Approve once and Deny.
        compose.onNodeWithTag("tool-line:push").assertExists()
        compose.onAllNodesWithText("git push origin fix/release-lint").assertCountEquals(2)
        compose.onAllNodesWithText("· 2 calls", substring = true).assertCountEquals(1)
        compose.onNodeWithText("Authorization required — Pushes to a remote branch").assertExists()
        compose.onNodeWithTag("approve-once:push").assertExists()
        compose.onNodeWithTag("deny:push").assertExists()
        compose.onNodeWithText("For this task").assertDoesNotExist()
        compose.onNodeWithText("Always allow…").assertDoesNotExist()
        compose.onNodeWithTag("tool-line:fix").assertExists()
        compose.onAllNodesWithText("6s").assertCountEquals(1)
        capture("task-tools-collapsed")

        // Opening the fold shows the narration, the thinking with its first line, and each run. On a short
        // screen the fold's header sits above the open run: bring it into view first.
        compose.onNodeWithText("Worked for 2m 37s").performScrollTo().performClick()
        compose.onNodeWithText("The lint step failed; checking its config.").assertExists()
        compose.onNodeWithText("Checking the failed CI run first").assertExists()
        compose.onAllNodesWithText("· 1 call", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("· 2 calls", substring = true).assertCountEquals(2)
        // The run sits below the fold on a short screen: bring it into view before opening it.
        compose.onAllNodesWithText("gh run view 4242 --log-failed").onFirst().performScrollTo().performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("tool-line:log").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodesWithText("4s").fetchSemanticsNodes().isNotEmpty())
        // The thinking and the run's header share an x; the run's call hangs 18 dp further in. Each is a
        // compact line that still takes a 48 dp touch, with the call's seconds right after its label.
        val thought = compose.onAllNodesWithTag("reasoning-tile").onFirst().getUnclippedBoundsInRoot()
        val header = compose.onAllNodesWithText("gh run view 4242 --log-failed").onFirst().getUnclippedBoundsInRoot()
        val call = compose.onNodeWithTag("tool-line:log").getUnclippedBoundsInRoot()
        assertEquals(thought.left.value, header.left.value, 0.5f)
        assertEquals(18f, call.left.value - header.left.value, 0.5f)
        assertTrue("A step row is ${call.height}", call.height >= 25.dp && call.height <= 30.dp)
        assertTrue("A thinking row is ${thought.height}", thought.height >= 25.dp && thought.height <= 30.dp)
        compose.onNodeWithTag("tool-line:log").assertTouchHeightIsEqualTo(48.dp)
        val inCall = hasAnyAncestor(hasTestTag("tool-line:log"))
        val label = compose.onNode(hasText("gh run view 4242 --log-failed") and inCall, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val time = compose.onNode(hasTestTag("elapsed-badge") and inCall, useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertEquals("The time starts 6 dp after the label", 6f, time.left.value - label.right.value, 0.5f)
        capture("task-tools-expanded")
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
