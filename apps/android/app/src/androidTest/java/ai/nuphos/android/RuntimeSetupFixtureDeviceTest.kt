package ai.nuphos.android

import androidx.compose.runtime.*
import androidx.compose.ui.autofill.ContentDataType
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.RuntimeSetupSheet
import ai.nuphos.android.ui.agent.ComposerSettingsChip
import ai.nuphos.android.ui.agent.agentRuntimeLabel
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

/** Compose test Activity, synthetic interceptor and injected browser. No socket or provider grant. */
@RunWith(AndroidJUnit4::class)
class RuntimeSetupFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val id = "saved-runtime"
    private val uuid = "00000000-0000-4000-8000-000000000001"
    private val requests = CopyOnWriteArrayList<Request>()
    private val browsers = CopyOnWriteArrayList<String>()
    private var catalog = "[]"
    private var status = "awaiting_authorization"
    private var provider = "codex"
    private var forbidden = false
    private var lostReceipt = false
    private var noLogin = false
    private var codeSubmitted = false
    private var expiry = "2030-01-01T00:00:00Z"
    private var online = true
    private var current = true
    private var administrator = true
    private var expired = 0
    private lateinit var store: RuntimeSetupStore
    private var sheetOpen by mutableStateOf(true)
    private val owner = RuntimeSelections()
    private val selection = owner.bind("synthetic-account", "507f1f77bcf86cd799439011")
    private fun runtime(runtimeId: String = id, active: Boolean = true, label: String = "Fixture Agent", kind: String = "external") = """{"id":"$runtimeId","provider":"$provider","label":"$label","status":"${if (active) "active" else "disabled"}","kind":"$kind"}"""
    private fun login() = """{"attemptId":"$uuid","state":"$status","expiresAt":"$expiry"${if (status == "awaiting_authorization") if (provider == "codex") ",\"verificationUri\":\"https://example.test/device\",\"userCode\":\"SYNTHETIC-CODE\"" else ",\"authorizationUrl\":\"https://example.test/claude\",\"codeSubmitted\":$codeSubmitted" else ""}}"""
    private val api = AgentRuntimeApi("synthetic-no-credentials", "507f1f77bcf86cd799439011", OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request(); requests += request
        val path = request.url.encodedPath
        var code = 200
        val body = when {
            request.method == "GET" && path.endsWith("/agent-runtimes") -> """{"runtimes":$catalog}"""
            request.method == "POST" && path.endsWith("/agent-runtimes") -> {
                if (forbidden) { code = 403; """{"error":{"code":"forbidden"}}""" } else {
                    code = 201; catalog = "[${runtime()}]"
                    if (lostReceipt) throw IOException("Synthetic lost creation receipt")
                    runtime()
                }
            }
            request.method == "POST" && path.endsWith("/login/code") -> {
                codeSubmitted = true; login()
            }
            request.method == "POST" && path.endsWith("/login") -> { code = 202; if (lostReceipt) throw IOException("Synthetic lost login receipt"); login() }
            request.method == "GET" && path.endsWith("/status") -> """{"online":$online}"""
            request.method == "GET" && path.endsWith("/login") -> if (noLogin) { code = 404; """{"error":{"code":"runtime_login_not_found"}}""" } else login()
            request.method == "DELETE" && path.endsWith("/login") -> { code = 204; status = "cancelled"; "" }
            request.method == "GET" && path == "/agent/devices" -> """{"devices":[]}"""
            request.method == "GET" && path.endsWith("/agent-runtimes/quota") -> """{"quotas":[]}"""
            else -> throw AssertionError("Unexpected synthetic request")
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
    }.build())
    private fun render() {
        compose.setContent {
            val scope = rememberCoroutineScope()
            val setup = remember { RuntimeSetupStore(api, scope, { current }, { administrator }, selection, { expired++ }) }
            store = setup
            NuphosTheme { if (sheetOpen) RuntimeSetupSheet(setup, { sheetOpen = false }, { browsers += it }) }
        }
        waitText("Choose runtime")
        compose.waitUntil(5_000) { store.state.catalogLoaded && !store.state.busy }
    }
    private fun waitText(text: String, substring: Boolean = false) {
        compose.waitUntil(5_000) { compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun click(text: String) = compose.onNodeWithText(text).performScrollTo().performClick()
    private fun signIn() = compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
    private fun gets(suffix: String) = requests.filter { it.method == "GET" && it.url.encodedPath.endsWith(suffix) }
    /** Choosing a runtime closes the sheet; open it again to see what it shows now. */
    private fun select(manage: Boolean = true) {
        compose.onNodeWithContentDescription("Use Fixture Agent").performScrollTo().performClick()
        compose.waitUntil(5_000) { selection.selectedId == id && !sheetOpen }
        compose.runOnIdle { sheetOpen = true }
        waitText("Choose runtime")
        compose.waitUntil(5_000) { store.state.catalogLoaded && !store.state.busy }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithContentDescription("Selected Fixture Agent").fetchSemanticsNodes().isNotEmpty()
        }
        if (manage && administrator) click("Manage computers and runtimes")
    }
    private fun posts(suffix: String) = requests.count { it.method == "POST" && it.url.encodedPath.endsWith(suffix) }
    @Test fun pickerGroupsAgentsAndKeepsManagementSeparate() {
        catalog = "[${runtime(runtimeId = "computer", label = "My laptop", kind = "local")},${runtime()}]"
        render()
        compose.onAllNodesWithText("Fixture Agent")[0].assertExists()
        compose.onAllNodesWithText("My laptop")[0].assertExists()
        compose.onAllNodesWithText("Create runtime").assertCountEquals(0)
        click("Manage computers and runtimes")
        compose.onNodeWithText("Create runtime").assertDoesNotExist()
        click("Back to runtimes")
        compose.onAllNodesWithText("Create runtime").assertCountEquals(0)
        compose.onAllNodesWithText("Fixture Agent")[0].assertExists()
        assertEquals(0, posts("/agent-runtimes"))
        assertEquals(0, posts("/login"))
    }

    @Test fun actualCatalogSelectionAndDisabledRemovalNeverFallback() {
        catalog = "[${runtime()}]"; render(); select(manage = false)
        catalog = "[${runtime(active = false)}]"; click("Refresh runtimes")
        waitText("The selected runtime is unavailable.", true)
        assertTrue(selection.reselectionRequired); assertNull(selection.binding)
        // The unavailable runtime leaves the list rather than stay selectable.
        compose.onNodeWithContentDescription("Selected Fixture Agent").assertDoesNotExist()
        compose.onNodeWithContentDescription("Use Fixture Agent").assertDoesNotExist()
        assertEquals(0, posts("/login"))
    }
    @Test fun homeSelectionLabelUpdatesAndDoesNotShowUnavailableAgent() {
        selection.saveCatalog(listOf(AgentRuntime("computer", "codex", "My laptop", "active", "local")))
        compose.setContent { NuphosTheme { ComposerSettingsChip(selection, agentRuntimeLabel(selection), {}) } }
        compose.onNodeWithText("Choose runtime").assertIsDisplayed()
        compose.onNodeWithContentDescription("Composer settings").assertIsDisplayed()
        compose.runOnIdle { assertTrue(selection.select("computer")) }
        compose.onNodeWithText("Codex · My laptop").assertIsDisplayed()
        compose.runOnIdle { selection.saveCatalog(emptyList()) }
        compose.onNodeWithText("Choose an available runtime").assertIsDisplayed()
        compose.onNodeWithText("Codex · My laptop").assertDoesNotExist()
    }

    @Test fun localAgentCanBeSelectedByTouchWithoutProviderWrites() {
        catalog = "[${runtime()},${runtime(runtimeId = "computer", label = "My laptop", kind = "local")}]"
        render()
        // A computer's runtimes are folded under its name.
        compose.onAllNodesWithText("My laptop")[0].performScrollTo().performClick()
        val card = compose.onNodeWithContentDescription("Use My laptop")
        card.performScrollTo().assertIsDisplayed().assertIsNotSelected()
        card.performTouchInput { click() }
        compose.waitUntil(5_000) { selection.selectedId == "computer" && !sheetOpen }
        compose.runOnIdle { sheetOpen = true }
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Selected My laptop").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Selected My laptop").assertIsSelected()
        assertEquals("computer", selection.binding?.runtimeId)
        assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun longAgentNameStaysInsideSelectableCard() {
        val name = "Long Agent name for a shared development workspace ".repeat(4)
        catalog = "[${runtime(label = name)}]"
        render()
        val card = compose.onNodeWithContentDescription("Use $name")
        card.performScrollTo().assertIsDisplayed()
        val cardBounds = card.fetchSemanticsNode().boundsInRoot
        val nameBounds = compose.onAllNodesWithText(name, useUnmergedTree = true).onLast().fetchSemanticsNode().boundsInRoot
        assertTrue("Name must stay inside the card", nameBounds.left >= cardBounds.left && nameBounds.right <= cardBounds.right)
        assertTrue("Name must leave room for the selection indicator", nameBounds.right < cardBounds.right)
        card.performClick()
        compose.waitUntil(5_000) { selection.selectedId == id }
    }

    @Test fun editorCannotSignInAndKeepsAccount() {
        administrator = false; catalog = "[${runtime()}]"; render(); select()
        compose.onAllNodesWithText("Create runtime").assertCountEquals(0)
        compose.onAllNodesWithTag("runtime-sign-in-start").assertCountEquals(0)
        assertEquals(0, expired)
    }
    @Test fun codexDeviceBrowserIsInjectedAndCancelUsesExactAttempt() {
        catalog = "[${runtime()}]"; render(); select()
        waitText("Sign in to Codex"); waitText("Use your own OpenAI account. Your plan's usage limits apply."); signIn()
        waitText("SYNTHETIC-CODE"); compose.onNodeWithText("Copy").assertExists(); waitText("Waiting for Codex…")
        click("Open sign-in page")
        assertEquals(listOf("https://example.test/device"), browsers)
        assertEquals("1", gets("/status").single().url.queryParameter("wake"))
        click("Cancel"); waitText("Sign-in didn't finish.")
        val request = requests.single { it.method == "DELETE" }
        assertEquals("""{"attemptId":"$uuid"}""", Buffer().also { request.body!!.writeTo(it) }.readUtf8())
        assertEquals(1, posts("/login"))
    }
    @Test fun claudeCodeStaysEphemeralAndConnectedRequiresCatalogRead() {
        provider = "claude-code"; catalog = "[${runtime()}]"; render(); select(); signIn()
        waitText("Authorization code"); click("Open sign-in page"); assertEquals(listOf("https://example.test/claude"), browsers)
        // Password managers must not treat the one-time code as a fillable credential.
        compose.onNodeWithText("Authorization code").assert(SemanticsMatcher.expectValue(SemanticsProperties.ContentDataType, ContentDataType.None))
        compose.onNodeWithText("Authorization code").performScrollTo().performTextInput("synthetic#state")
        // The field keeps focus while the sheet polls, so the keyboard can still be animating in; a
        // coordinate tap may land on the moving layout. Invoke the button's action directly, once a real tap could too.
        compose.onNodeWithText("Continue").performScrollTo().assertIsEnabled().performSemanticsAction(SemanticsActions.OnClick)
        compose.waitUntil(5_000) { codeSubmitted && !store.state.busy }
        compose.onAllNodesWithText("Authorization code").assertCountEquals(0)
        // The sheet polls while it is in front; a connected sign-in waits for Done.
        status = "connected"; compose.waitUntil(10_000) { compose.onAllNodesWithText("Connected").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(5_000) { !store.state.busy }
        assertTrue(requests.last().url.encodedPath.endsWith("/agent-runtimes")); assertEquals(id, selection.binding?.runtimeId)
        assertTrue(sheetOpen); click("Done"); compose.waitUntil(5_000) { !sheetOpen }
    }
    @Test fun expiryDismissalAndSourceRevocationStopAttemptWork() {
        expiry = "2020-01-01T00:00:00Z"; catalog = "[${runtime()}]"; render(); select(); signIn()
        waitText("Sign-in didn't finish."); compose.onNodeWithText("Cancel").assertDoesNotExist()
        compose.onNodeWithTag("runtime-sign-in-start").assertTextEquals("Try again")
        compose.onNodeWithContentDescription("Close runtime picker").performClick(); compose.runOnIdle { assertNull(store.state.attempt); current = false; store.refreshLogin() }
        assertEquals(1, posts("/login"))
    }
    @Test fun uncertainLogin404CannotBecomeConnectedOrRestart() {
        lostReceipt = true; noLogin = true; catalog = "[${runtime()}]"; render(); select(); signIn()
        waitText("No actor-bound sign-in was found.", true)
        // "Try again" reads the uncertain sign-in rather than start another.
        compose.onNodeWithTag("runtime-sign-in-start").assertTextEquals("Try again"); signIn()
        waitText("No actor-bound sign-in was found.", true)
        assertEquals(1, posts("/login")); assertNull(store.state.attempt)
    }
    @Test fun offlineRuntimeIsWokenAndAwaitedBeforeSignInStarts() {
        online = false; catalog = "[${runtime()}]"; render(); select(); signIn()
        waitText("Starting your runtime…"); waitText("A new runtime takes a moment to start.")
        compose.waitUntil(5_000) { gets("/status").size >= 2 }
        assertEquals(0, posts("/login"))
        assertTrue(gets("/status").all { it.url.queryParameter("wake") == "1" })
        online = true
        compose.waitUntil(10_000) { posts("/login") == 1 }
        waitText("SYNTHETIC-CODE")
        compose.onAllNodesWithText("Starting your runtime…").assertCountEquals(0)
    }
    @Test fun closingWhileWaitingNeverStartsSignIn() {
        online = false; catalog = "[${runtime()}]"; render(); select(); signIn()
        waitText("Starting your runtime…")
        compose.onNodeWithContentDescription("Close runtime picker").performClick()
        compose.waitUntil(5_000) { !sheetOpen }
        val polls = gets("/status").size; online = true
        Thread.sleep(4_500)
        assertEquals(polls, gets("/status").size); assertEquals(0, posts("/login"))
    }
    @Test fun newSessionCapturesExactBindingWithoutNativeAdmission() {
        catalog = "[${runtime()}]"; render(); select()
        compose.runOnIdle {
            val session = ChatSession.fresh("synthetic", "507f1f77bcf86cd799439011", selection.binding)
            assertNull(session.agentRuntime); assertFalse(session.isNative)
            val binding = session.outgoingCreationBinding!!
            val request = AgentChatApi.chatRequest("synthetic", AgentChatApi.ChatRequest(session.sessionId, session.teamId,
                emptyList(), streamId = "synthetic-stream", runtimeId = binding.runtimeId, agentRuntime = binding.agentRuntime))
            val body = Buffer().also { request.body!!.writeTo(it) }.readUtf8()
            assertTrue(body.contains("\"runtimeId\":\"$id\"")); assertTrue(body.contains("\"agentRuntime\":\"codex\""))
        }
    }
}
