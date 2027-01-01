package ai.nuphos.android

import androidx.compose.ui.platform.ViewRootForTest
import android.view.WindowManager
import android.graphics.Bitmap
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.NewRuntimeSheet
import ai.nuphos.android.ui.agent.RuntimeSetupSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** API keys, names, custom endpoints and Custom ACP, on the product sheets with synthetic transports. */
@RunWith(AndroidJUnit4::class)
class AddRuntimeFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val key = "sk-ant-synthetic-" + "x".repeat(24)
    private val answers = mutableListOf<String>(); private val names = mutableListOf<String>()
    private val saves = mutableListOf<CustomProviderDraft>(); private var removed = 0
    private var saved: CustomProvider? = null
    private var check = CustomProviderCheck("gateway.example.com", true, 212, null, 2, 2)
    private var refuse: String? = null
    private var held = false; @Volatile private var offline = false
    private val saving = kotlinx.coroutines.CompletableDeferred<Unit>()
    private var finished = false; private var cancels = 0
    private var runtime = AgentRuntime("local", "claude-code", "Claude Code on Studio", "active", "local", signedIn = false,
        local = RuntimeHost("host", "Studio", true, "Claude Code"))
    private var login = RuntimeLogin("00000000-0000-4000-8000-000000000001", "awaiting_authorization", Long.MAX_VALUE / 2, authorizationUrl = "https://example.test/authorize")
    private val device = RuntimeDevice("host", "Studio", true, null, "unavailable", null, null, null, "owner",
        customProviders = setOf("claude-code", "codex", "opencode"), customAgentRemote = true)
    private val transport = object : RuntimeTransport {
        override suspend fun catalog() = listOf(runtime)
        override suspend fun start(runtimeId: String) = login
        override suspend fun login(runtimeId: String) = if (offline) throw java.io.IOException() else login
        override suspend fun cancel(runtimeId: String, attemptId: String) { cancels++ }
        override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin {
            answers += code
            if (code == RUNTIME_SIGN_OUT) { runtime = runtime.copy(signedIn = false, local = runtime.local?.copy(apiKey = false)); return login.copy(state = "signed_out") }
            if (held) return login.copy(codeSubmitted = true).also { login = it }
            refuse?.let { return login.copy(state = "failed", error = it) }
            runtime = runtime.copy(signedIn = true, local = runtime.local?.copy(apiKey = true))
            return login.copy(state = "connected")
        }
    }
    private val computer = object : RuntimeComputerTransport {
        override suspend fun rename(deviceId: String, agent: String, label: String) { names += label; runtime = runtime.copy(local = runtime.local?.copy(agentLabel = label)) }
        override suspend fun customProvider(deviceId: String, agent: String) = saved
        override suspend fun saveCustomProvider(deviceId: String, agent: String, draft: CustomProviderDraft) { saves += draft; if (held) saving.await(); saved = CustomProvider(draft.url, draft.modelIds, draft.azure) }
        override suspend fun removeCustomProvider(deviceId: String, agent: String) { removed++; saved = null }
        override suspend fun checkCustomProvider(deviceId: String, agent: String, draft: CustomProviderDraft) = check
    }
    private fun text(id: Int, vararg args: Any) = InstrumentationRegistry.getInstrumentation().targetContext.getString(id, *args)
    /** The sheets are secure windows, which a screenshot leaves black, so this one is opened up before it is taken. */
    private fun shot(name: String) {
        compose.waitForIdle()
        val sheet = (compose.onAllNodes(isRoot()).fetchSemanticsNodes().last().root as ViewRootForTest).view.rootView
        compose.runOnUiThread {
            val window = sheet.layoutParams as WindowManager.LayoutParams
            window.flags = window.flags and WindowManager.LayoutParams.FLAG_SECURE.inv()
            sheet.context.getSystemService(WindowManager::class.java).updateViewLayout(sheet, window)
        }
        compose.waitForIdle(); android.os.SystemClock.sleep(500)
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        listOfNotNull(InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
    private fun setup(scope: kotlinx.coroutines.CoroutineScope): RuntimeSetupStore =
        RuntimeSetupStore(transport, scope, { true }, { false }, RuntimeSelections.Selection("synthetic", "507f1f77bcf86cd799439011"), {}, loginAllowed = { true }, useSelectedRuntime = false)
    private fun open(value: AgentRuntime, on: RuntimeDevice = device) {
        runtime = value
        compose.setContent {
            val scope = rememberCoroutineScope()
            val store = remember { setup(scope) }
            NuphosTheme { Surface(Modifier.fillMaxSize()) {
                RuntimeSetupSheet(store, { finished = true }, initialManaging = true, initialSignInRuntimeId = value.id, inventoryMode = true, devices = listOf(on), computer = computer)
            } }
        }
    }
    private fun wait(tag: String) = compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    private fun waitText(value: String) = compose.waitUntil(5_000) { compose.onAllNodesWithText(value).fetchSemanticsNodes().isNotEmpty() }
    // Not a touch: typing raises the keyboard, and a tap aimed while the sheet is still moving for it misses the button
    // (#9442). The click action skips the enabled check a touch makes, so assert it.
    private fun tap(tag: String) = compose.onNodeWithTag(tag).performScrollTo().assertIsEnabled().performSemanticsAction(SemanticsActions.OnClick)

    @Test fun aKeySignsInAfterARefusedOne() {
        open(runtime); wait("runtime-use-key"); tap("runtime-use-key"); shot("add-runtime-key.png")
        compose.onNodeWithTag("runtime-key-sign-in").assertIsNotEnabled()
        compose.onNodeWithTag("runtime-key").performTextInput("sk-proj-" + "x".repeat(24))
        compose.onNodeWithTag("runtime-key-sign-in").assertIsNotEnabled()
        refuse = "Anthropic turned down this key."
        compose.onNodeWithTag("runtime-key").performTextReplacement(key)
        assertFalse("The key is masked", compose.onNodeWithTag("runtime-key").fetchSemanticsNode().config[SemanticsProperties.EditableText].text.contains("sk-ant"))
        tap("runtime-key-sign-in"); waitText("Anthropic turned down this key."); shot("add-runtime-key-refused.png")
        assertEquals("", compose.onNodeWithTag("runtime-key").fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        refuse = null
        compose.onNodeWithTag("runtime-key").performTextInput(key); tap("runtime-key-sign-in")
        waitText(text(R.string.agent_signin_connected)); shot("add-runtime-key-connected.png")
        assertEquals(listOf(key, key), answers)
    }
    @Test fun aSentKeyCanBeCancelled() {
        held = true
        open(runtime); wait("runtime-use-key"); tap("runtime-use-key"); compose.onNodeWithTag("runtime-key").performTextInput(key); tap("runtime-key-sign-in")
        wait("runtime-key-cancel"); compose.waitUntil(5_000) { login.codeSubmitted }; compose.waitForIdle(); tap("runtime-key-cancel")
        wait("runtime-key"); assertEquals(1, cancels)
    }
    @Test fun aSentKeyCanBeReadAgainAfterTheConnectionDrops() {
        held = true
        open(runtime); wait("runtime-use-key"); tap("runtime-use-key"); compose.onNodeWithTag("runtime-key").performTextInput(key); tap("runtime-key-sign-in")
        wait("runtime-key-cancel"); offline = true
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-key-retry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("runtime-key-cancel").assertDoesNotExist()
        offline = false; login = login.copy(state = "connected"); tap("runtime-key-retry")
        waitText(text(R.string.agent_signin_connected)); assertEquals(listOf(key), answers)
    }
    /** Drags the sheet by its header, then taps outside it, then presses back. */
    private fun tryToLeave() {
        val root = compose.onAllNodes(isRoot()).onLast()
        compose.onNodeWithText(text(R.string.agent_endpoint_custom)).performTouchInput { swipe(center, center + androidx.compose.ui.geometry.Offset(0f, 1_800f), 300) }
        compose.waitForIdle(); root.performTouchInput { click(androidx.compose.ui.geometry.Offset(width / 2f, 60f)) }
        compose.waitForIdle(); androidx.test.espresso.Espresso.pressBack(); compose.waitForIdle()
    }
    @Test fun backLeavesTheEndpointFormAndThenTheSheet() {
        open(runtime); wait("runtime-endpoint"); tap("runtime-endpoint"); wait("endpoint-url")
        androidx.test.espresso.Espresso.pressBack(); wait("runtime-endpoint")
        compose.onNodeWithTag("runtime-sign-in-start").assertIsDisplayed(); compose.onNodeWithTag("endpoint-url").assertDoesNotExist(); assertFalse(finished)
        androidx.test.espresso.Espresso.pressBack(); compose.waitUntil(5_000) { finished }
    }
    @Test fun swipingTheEndpointFormAwayClosesTheSheet() {
        open(runtime); wait("runtime-endpoint"); tap("runtime-endpoint"); wait("endpoint-url")
        compose.onNodeWithText(text(R.string.agent_endpoint_custom)).performTouchInput { swipe(center, center + androidx.compose.ui.geometry.Offset(0f, 1_800f), 300) }
        compose.waitUntil(5_000) { finished }
    }
    @Test fun theSheetStaysWhileAnEndpointIsSaved() {
        held = true
        open(runtime); wait("runtime-endpoint"); tap("runtime-endpoint"); wait("endpoint-url")
        compose.onNodeWithTag("endpoint-url").performTextInput("https://gateway.example.com"); compose.onNodeWithTag("endpoint-key").performScrollTo().performTextInput("synthetic-key")
        tap("endpoint-save"); compose.waitUntil(5_000) { saves.isNotEmpty() }
        tryToLeave(); compose.onNodeWithTag("endpoint-save").performScrollTo().assertIsDisplayed(); assertFalse(finished)
        saving.complete(Unit); wait("runtime-endpoint"); compose.onNodeWithTag("runtime-endpoint").performScrollTo().assertIsDisplayed()
    }
    @Test fun aKeyIsRemovedAndTheRuntimeRenamed() {
        open(runtime.copy(signedIn = true, local = runtime.local?.copy(apiKey = true))); wait("runtime-name"); shot("add-runtime-signed-in-key.png")
        compose.onNodeWithTag("runtime-name-save").assertIsNotEnabled()
        compose.onNodeWithTag("runtime-name").performTextReplacement(" Work "); tap("runtime-name-save")
        compose.waitUntil(5_000) { names.isNotEmpty() }; assertEquals(listOf("Work"), names)
        wait("runtime-key-remove"); compose.waitForIdle(); tap("runtime-key-remove")
        wait("runtime-sign-in-start"); assertEquals(listOf(RUNTIME_SIGN_OUT), answers); shot("add-runtime-key-removed.png")
    }
    @Test fun anEndpointIsTestedSavedAndRemoved() {
        open(runtime.copy(provider = "codex", local = runtime.local?.copy(agentLabel = "Codex"))); wait("runtime-endpoint"); tap("runtime-endpoint"); wait("endpoint-url")
        compose.onNodeWithTag("endpoint-url").performTextInput("http://gateway.example.com"); compose.onNodeWithText(text(R.string.agent_endpoint_url_invalid)).assertExists()
        compose.onNodeWithTag("endpoint-url").performTextReplacement("https://gateway.example.com/v1")
        compose.onNodeWithTag("endpoint-key").performScrollTo().performTextInput("synthetic-key")
        compose.onNodeWithTag("endpoint-models").performScrollTo().performTextInput("gpt-large\ngpt-small")
        check = check.copy(failure = CustomProviderCheck.Failure.Api); tap("endpoint-check"); wait("endpoint-result")
        val restarts = text(R.string.agent_endpoint_restarts, runtime.label); compose.onNodeWithText(restarts).assertDoesNotExist()
        compose.onNodeWithTag("endpoint-save").performScrollTo().assertIsNotEnabled(); shot("add-runtime-endpoint-refused.png")
        check = check.copy(failure = null); tap("endpoint-check")
        waitText("✓ " + text(R.string.agent_endpoint_models_answered, 2, 2)); compose.onNodeWithTag("endpoint-result").performScrollTo(); shot("add-runtime-endpoint-tested.png")
        tap("endpoint-save"); compose.waitUntil(5_000) { saves.isNotEmpty() }
        assertEquals("synthetic-key", saves.single().apiKey); assertEquals(listOf("gpt-large", "gpt-small"), saves.single().modelIds)
        wait("runtime-endpoint"); tap("runtime-endpoint"); wait("endpoint-remove")
        compose.onNodeWithText(restarts).performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("endpoint-key").performScrollTo().assertIsNotEnabled(); shot("add-runtime-endpoint-saved.png")
        tap("endpoint-remove"); waitText(text(R.string.agent_endpoint_remove_title))
        compose.onAllNodesWithText(text(R.string.agent_endpoint_remove)).onLast().performClick(); compose.waitUntil(5_000) { removed == 1 }
        wait("runtime-sign-in-start"); assertFalse("Removing it does not finish the sheet", finished)
    }
    @Test fun aRuntimeOnAnEndpointNamesItInsteadOfAnAccount() {
        open(runtime.copy(signedIn = true, local = runtime.local?.copy(customProvider = "gateway.example.com"))); wait("runtime-endpoint")
        compose.onNodeWithTag("runtime-endpoint").assertTextContains("gateway.example.com", substring = true)
        compose.onNodeWithTag("runtime-sign-in-again").assertDoesNotExist(); shot("add-runtime-on-endpoint.png")
    }
    @Test fun azureAsksForAResourceAndDeployments() {
        open(runtime.copy(provider = "codex", local = runtime.local?.copy(agentLabel = "Codex"))); wait("runtime-endpoint"); tap("runtime-endpoint"); wait("endpoint-type"); tap("endpoint-type")
        waitText(text(R.string.agent_endpoint_azure)); compose.onNodeWithText(text(R.string.agent_endpoint_azure)).performClick(); wait("endpoint-resource")
        compose.onNodeWithTag("endpoint-resource").performTextInput("https://acme"); compose.onNodeWithText(text(R.string.agent_endpoint_resource_invalid)).assertExists()
        compose.onNodeWithTag("endpoint-resource").performTextReplacement("acme-openai"); shot("add-runtime-endpoint-azure.png")
        compose.onNodeWithTag("endpoint-save").performScrollTo().assertIsNotEnabled()
    }
    @Test fun anOlderComputerOffersNoEndpoint() {
        open(runtime, device.copy(customProviders = emptySet())); wait("runtime-use-key"); compose.onNodeWithTag("runtime-endpoint").assertDoesNotExist()
    }
    @Test fun customAcpHidesItsValuesAndIsAdded() {
        val added = mutableListOf<CustomAcpDraft>()
        lateinit var store: NewRuntimeStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            store = remember { NewRuntimeStore(object : RuntimeCreationTransport {
                override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime = error("Not created here")
                override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String { added += draft; saving.await(); return "custom" }
                override suspend fun discard(deviceId: String, instanceId: String) = Unit
            }, scope, device, { emptyList() }, { true }, {}, { finished = true }) }
            val setup = remember { setup(scope) }
            NuphosTheme { Surface(Modifier.fillMaxSize()) { NewRuntimeSheet(store, setup, computer) } }
        }
        compose.onNodeWithTag("new-runtime-provider-custom").performScrollTo(); shot("add-runtime-list.png"); tap("new-runtime-provider-custom")
        compose.onNodeWithTag("custom-acp-command").performScrollTo().performTextInput("/opt/acme/agent")
        compose.onNodeWithTag("custom-acp-args").performScrollTo().performTextInput("--acp")
        compose.onNodeWithTag("custom-acp-env").performScrollTo().performTextInput("ACME_TOKEN=synthetic")
        assertEquals("ACME_TOKEN=•••••••••", compose.onNodeWithTag("custom-acp-env").fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        compose.onNodeWithText(text(R.string.new_runtime_acp_readable)).performScrollTo().assertIsDisplayed()
        shot("add-runtime-custom-acp.png")
        tap("new-runtime-continue"); compose.waitUntil(5_000) { added.isNotEmpty() }
        compose.onNodeWithText(text(R.string.new_runtime_title)).performTouchInput { swipe(center, center + androidx.compose.ui.geometry.Offset(0f, 1_800f), 300) }
        compose.waitForIdle(); androidx.test.espresso.Espresso.pressBack(); compose.waitForIdle()
        compose.onNodeWithTag("new-runtime-continue").performScrollTo().assertIsDisplayed(); assertFalse("The sheet stays while it is added", finished)
        saving.complete(Unit); compose.waitUntil(5_000) { finished }
        assertEquals(listOf(CustomAcpDraft("/opt/acme/agent", "--acp", "ACME_TOKEN=synthetic")), added); assertEquals(CustomAcpDraft(), store.acp)
    }
}
