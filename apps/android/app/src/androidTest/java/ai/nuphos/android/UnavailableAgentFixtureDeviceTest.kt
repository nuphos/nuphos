package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.agent.RuntimeInventory
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.*
import org.junit.runner.RunWith
import java.io.File

/** #8830: an agent that is not available on a connected computer says so, never "offline". Synthetic data only. */
@RunWith(AndroidJUnit4::class)
class UnavailableAgentFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val token = "synthetic-unavailable-agent"
    private val team = Team("507f1f77bcf86cd799439011", "Synthetic workspace")
    private val runtimeId = "local_u_studio_codex"
    private val reason = "Codex could not start on this computer: the codex command was not found on the PATH that Nuphos searches. " +
        "Install the Codex command line tool on Studio Mac, make sure it runs from a new terminal window, then reopen Nuphos there so it can check again."
    private val offline = "The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime."
    /** Null for a computer that really is offline. */
    private var probeError: String? = reason
    private val originals = mutableMapOf<String, OkHttpClient>()
    private lateinit var auth: AuthSession
    private lateinit var store: AgentStore
    private lateinit var savedAccess: Any

    private fun runtimes() = """{"runtimes":[{"id":"$runtimeId","provider":"codex","label":"Codex","status":"active","kind":"local",
        "local":{"deviceId":"studio","deviceLabel":"Studio Mac","online":false${probeError?.let { ",\"probeError\":\"$it\"" } ?: ""}}}]}"""

    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }

    @Before fun setup() {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            var code = 200
            val body = when {
                path.endsWith("/agent-runtimes") -> runtimes()
                path == "/agent/chat" -> { code = 409; """{"error":{"code":"runtime_offline","message":"offline","requestId":"req"}}""" }
                path == "/agent/conversations/fixture" ->
                    """{"title":"Release ops","isOwner":true,"canManage":true,"runtimeId":"$runtimeId","messages":[{"id":"one","role":"assistant","parts":[{"type":"text","text":"Earlier answer"}]}]}"""
                path == "/agent/conversations/chat-a" ->
                    """{"kind":"channel","title":"Release Lead","faces":[{"id":"bot-1","name":"Release Lead","agent":{"avatar":"05"}}],"transcriptUpdatedAt":"t1","messageCount":1,"messages":[{"id":"p1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"me","displayName":"Jordan Lee"},"sentAt":"2026-11-03T09:01:00Z"},"parts":[{"type":"text","text":"Ship it"}]}]}"""
                path.endsWith("/agents") ->
                    """{"agents":[{"sessionId":"bot-1","title":"Release Lead","ownerId":"me","avatar":"05","presence":{"state":"offline","reason":"agent_unavailable","message":"$reason"}}]}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
        }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val app = context.applicationContext as NuphosApplication
        savedAccess = accessState().value
        auth = AuthSession(app, app.tokenStore)
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        state(auth, "state", AuthSession.State.SignedIn(NuphosUser.preview))
        AiAccess.activate(token); AiAccess.grant(token)
        store = AgentStore(token, context)
        state(store, "selectedTeam", team)
        store.acceptMemberships(listOf(team))
        runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
    }

    @After fun cleanup() {
        store.disposeForConsent()
        (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
        accessState().value = savedAccess
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    @Test fun theInventorySaysUnavailableAndWhy() {
        val catalog = runBlocking { AgentRuntimeApi(token, team.id).catalog() }
        lateinit var runtimes: RuntimesStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            runtimes = remember { RuntimesStore(scope, { true }, { catalog }, { emptyMap() },
                { listOf(RuntimeDevice("studio", "Studio Mac", true, null, "offline", null, null, null, "owner")) }, {}) }
            LaunchedEffect(runtimes) { runtimes.refresh() }
            NuphosTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                RuntimeInventory(runtimes, {}, {}, deleteBox = {})
            } }
        }
        compose.waitUntil(5_000) { runtimes.loaded }
        shot("unavailable-android-runtimes")
        compose.onNodeWithText("Unavailable · $reason", substring = true, useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun theChatSaysWhyBeforeAndAfterARefusedSend() {
        openTask()
        waitForHint(reason)
        shot("unavailable-android-composer")
        val saidBefore = compose.onAllNodesWithText(reason).fetchSemanticsNodes().size
        send()
        shot("unavailable-android-refused")
        Assert.assertEquals("The composer line says why", 1, saidBefore)
        compose.onAllNodesWithText(offline).assertCountEquals(0)
        compose.onAllNodesWithText(reason).onFirst().assertIsDisplayed()
        compose.onNodeWithText("Switch runtime").assertIsDisplayed()
    }

    @Test fun anOfflineComputerStillSaysOffline() {
        probeError = null
        openTask()
        waitForHint(offline)
        send()
        shot("offline-android-refused")
        compose.onAllNodesWithText(offline).onFirst().assertIsDisplayed()
        compose.onNodeWithText("Switch runtime").assertIsDisplayed()
    }

    @Test fun theBotChatSaysWhyItsAgentIsUnavailable() {
        show { ChannelScreen("chat-a", onBack = {}, onLink = {}) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Ship it").fetchSemanticsNodes().isNotEmpty() }
        waitForHint(reason)
        shot("unavailable-android-bot-chat")
        compose.onNodeWithText(reason).assertIsDisplayed()
    }

    private fun show(content: @Composable () -> Unit) = compose.setContent {
        NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth, LocalAgentStore provides store) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
        } }
    }

    private fun openTask() {
        show { ConversationScreen("fixture", false, {}, rememberNavController()) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Earlier answer").fetchSemanticsNodes().isNotEmpty() }
    }

    /** Waits for [text] without failing, so the screenshot also records a screen that never says it. */
    private fun waitForHint(text: String) {
        runCatching { compose.waitUntil(8_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() } }
    }

    private fun send() {
        compose.runOnIdle { Assert.assertTrue(store.session("fixture", "Fixture").send("Restart the pods")) }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("failed-submission").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(500) // Platform window/compositor settling, not product loading.
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        listOfNotNull(context.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
}
