package ai.nuphos.android

import android.content.res.Configuration
import android.graphics.Bitmap
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.agent.NewRuntimeSheet
import ai.nuphos.android.ui.agent.RuntimeInventory
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.Locale

/** Product sheets with synthetic transports; no account or provider login is contacted. */
@RunWith(AndroidJUnit4::class)
class NewRuntimeFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private lateinit var store: NewRuntimeStore
    private var creates = 0; private var deletes = 0; private var finished = false
    private fun shot(name: String) {
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.waitForIdleSync()
        val shot = instrumentation.uiAutomation.takeScreenshot()
        // The additional test output is what CI uploads with the report.
        listOfNotNull(instrumentation.targetContext.getExternalFilesDir(null), InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, name).outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
    /** Whoever a computer is shared with adds runtimes to it (#7535). */
    @Test fun sharedComputerOffersCreate() {
        lateinit var inventory: RuntimesStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            inventory = remember { RuntimesStore(scope, { true }, { emptyList() }, { emptyMap() },
                { listOf(RuntimeDevice("use-only", "Shared Laptop", true, null, "unavailable", null, null, null, "use")) }, {}) }
            LaunchedEffect(inventory) { inventory.refresh() }
            NuphosTheme { Surface(Modifier.fillMaxSize()) { RuntimeInventory(inventory, {}) } }
        }
        compose.waitUntil { inventory.loaded }
        compose.onNodeWithTag("new-runtime-use-only").assertIsDisplayed()
        compose.onNodeWithText(InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.new_runtime_install, "Shared Laptop")).assertDoesNotExist()
        shot("new-runtime-shared-computer.png")
    }
    /** An older backend names no access level: a listed computer is enough, as on Desktop and iOS. */
    @Test fun computerWithoutAccessOffersCreate() {
        lateinit var inventory: RuntimesStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            inventory = remember { RuntimesStore(scope, { true }, { emptyList() }, { emptyMap() },
                { listOf(RuntimeDevice("no-access", "Shared Laptop", true, null, "unavailable", null, null, null)) }, {}) }
            LaunchedEffect(inventory) { inventory.refresh() }
            NuphosTheme { Surface(Modifier.fillMaxSize()) { RuntimeInventory(inventory, {}) } }
        }
        compose.waitUntil { inventory.loaded }
        compose.onNodeWithTag("new-runtime-no-access").assertIsDisplayed()
    }
    /** A Windows computer is not offered the runtimes that run on macOS and Linux only. */
    @Test fun windowsComputerLeavesOutMacAndLinuxOnlyProviders() {
        var platform by mutableStateOf("darwin")
        compose.setContent {
            val scope = rememberCoroutineScope()
            val sheet = remember(platform) { NewRuntimeStore(object : RuntimeCreationTransport {
                override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime = error("Not created here")
                override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String = error("Not added here")
                override suspend fun discard(deviceId: String, instanceId: String) = Unit
            }, scope, RuntimeDevice("host", "Studio", true, null, "unavailable", null, null, null, "manage", platform = platform), { emptyList() }, { true }, {}, {}) }
            val setup = remember { RuntimeSetupStore(object : RuntimeTransport {
                override suspend fun catalog() = emptyList<AgentRuntime>()
                override suspend fun start(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun login(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun cancel(runtimeId: String, attemptId: String) = Unit
            }, scope, { true }, { false }, RuntimeSelections.Selection("synthetic", "507f1f77bcf86cd799439011"), {},
                loginAllowed = { true }, useSelectedRuntime = false) }
            NuphosTheme(darkTheme = false) { Surface(Modifier.fillMaxSize()) { NewRuntimeSheet(sheet, setup) } }
        }
        fun offered(os: String) = run {
            compose.runOnIdle { platform = os }
            compose.onNodeWithTag("new-runtime-provider-omp").performScrollTo().assertIsDisplayed()
            shot("new-runtime-platform-$os.png")
            listOf("cursor", "codebuddy", "minimax", "copilot").map { compose.onAllNodesWithTag("new-runtime-provider-$it").fetchSemanticsNodes().size }
        }
        assertEquals(listOf(1, 1, 1, 1), offered("darwin"))
        assertEquals(listOf(0, 0, 0, 0), offered("win32"))
    }
    /** Each Antigravity has an account of its own: the list offers it where it is missing, to add another where one is signed in, and to sign in again where it is signed out. */
    @Test fun antigravityIsListedOnEveryComputer() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val app = instrumentation.targetContext
        val zh = app.createConfigurationContext(Configuration(app.resources.configuration).apply { setLocale(Locale.forLanguageTag("zh-CN")) })
        val device = RuntimeDevice("host", "Studio", true, null, "unavailable", null, null, null, "manage")
        fun antigravity(signedIn: Boolean) = AgentRuntime("agy", "antigravity", "Antigravity", "active", "local", signedIn = signedIn,
            local = RuntimeHost("host", "Studio", true, "Antigravity"))
        val states = linkedMapOf(
            "no-antigravity" to emptyList(),
            "signed-in" to listOf(antigravity(signedIn = true)),
            "signed-out" to listOf(antigravity(signedIn = false)),
        )
        var state by mutableStateOf("no-antigravity")
        compose.setContent {
            val scope = rememberCoroutineScope()
            val existing = states.getValue(state)
            val sheet = remember(state) { NewRuntimeStore(object : RuntimeCreationTransport {
                override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime = error("Not created here")
                override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String = error("Not added here")
                override suspend fun discard(deviceId: String, instanceId: String) = Unit
            }, scope, device, { existing }, { true }, {}, {}) }
            val setup = remember { RuntimeSetupStore(object : RuntimeTransport {
                override suspend fun catalog() = emptyList<AgentRuntime>()
                override suspend fun start(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun login(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun cancel(runtimeId: String, attemptId: String) = Unit
            }, scope, { true }, { false }, RuntimeSelections.Selection("synthetic", "507f1f77bcf86cd799439011"), {},
                loginAllowed = { true }, useSelectedRuntime = false) }
            CompositionLocalProvider(LocalContext provides zh, LocalConfiguration provides zh.resources.configuration, LocalResources provides zh.resources) {
                NuphosTheme(darkTheme = false) { Surface(Modifier.fillMaxSize()) { NewRuntimeSheet(sheet, setup) } }
            }
        }
        // Every state is captured before any assertion, so a failing run still shows all three.
        val rows = states.keys.associateWith { name ->
            compose.runOnIdle { state = name }
            // OpenCode follows Antigravity's place in the list, so each shot shows where its row is or would be.
            compose.onNodeWithTag("new-runtime-provider-opencode").performScrollTo().assertIsDisplayed()
            shot("new-runtime-antigravity-$name.png")
            compose.onAllNodesWithTag("new-runtime-provider-antigravity").fetchSemanticsNodes().size
        }
        assertEquals("A computer without Antigravity is offered it", 1, rows["no-antigravity"])
        assertEquals("A computer with a signed-in Antigravity is offered another", 1, rows["signed-in"])
        assertEquals("A signed-out Antigravity is offered its sign-in", 1, rows["signed-out"])
        compose.runOnIdle { state = "signed-out" }
        compose.onNodeWithTag("new-runtime-provider-antigravity").performScrollTo().assertIsEnabled()
        compose.onNodeWithText(zh.getString(R.string.new_runtime_sign_in, "Antigravity")).assertIsDisplayed()
    }
    /** A new Antigravity is named like any other runtime, then taken to its sign-in; leaving it removes the new instance. */
    @Test fun aNewAntigravityIsNamedThenSignedIn() {
        val device = RuntimeDevice("host", "Synthetic Studio", true, null, "unavailable", null, null, null, "manage")
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        var dark by mutableStateOf(false)
        compose.setContent {
            val scope = rememberCoroutineScope()
            store = remember { NewRuntimeStore(object : RuntimeCreationTransport {
                override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime {
                    creates++; gate.await(); return CreatedRuntime(instanceId, "local_owner_host_antigravity", label)
                }
                override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String = error("Not added here")
                override suspend fun discard(deviceId: String, instanceId: String) { deletes++ }
            }, scope, device, { emptyList() }, { true }, {}, { finished = true }) }
            val setup = remember { RuntimeSetupStore(object : RuntimeTransport {
                override suspend fun catalog() = emptyList<AgentRuntime>()
                override suspend fun start(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun login(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun cancel(runtimeId: String, attemptId: String) = Unit
            }, scope, { true }, { false }, RuntimeSelections.Selection("synthetic", "507f1f77bcf86cd799439011"), {},
                loginAllowed = { true }, useSelectedRuntime = false) }
            NuphosTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize()) { NewRuntimeSheet(store, setup) } }
        }
        for (theme in listOf("light", "dark")) {
            compose.runOnIdle { dark = theme == "dark" }
            compose.onNodeWithTag("new-runtime-provider-antigravity").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Antigravity").assertIsDisplayed()
            shot("new-runtime-antigravity-install-list-$theme.png")
        }
        compose.runOnIdle { dark = false }
        compose.onNodeWithTag("new-runtime-provider-antigravity").performScrollTo().performClick()
        compose.onNodeWithTag("new-runtime-name").assertTextContains("Antigravity")
        compose.runOnIdle { assertEquals("Antigravity is not created before it is named", 0, creates) }
        for (theme in listOf("light", "dark")) {
            compose.runOnIdle { dark = theme == "dark" }
            shot("new-runtime-antigravity-name-$theme.png")
        }
        compose.runOnIdle { dark = false }
        compose.onNodeWithTag("new-runtime-continue").performClick()
        compose.waitUntil { creates == 1 }
        compose.onNodeWithTag("new-runtime-continue").assertIsNotEnabled()
        gate.complete(Unit)
        compose.waitUntil { store.runtime != null }
        assertEquals("local_owner_host_antigravity", store.runtime?.id)
        compose.runOnIdle { store.close() }
        compose.waitUntil { deletes == 1 }
        assertEquals(1, creates)
    }
    @Test fun chooseNameCreateThenCancelCleansOnlyNewRuntime() {
        val device = RuntimeDevice("host", "Synthetic Laptop", true, null, "unavailable", null, null, null, "manage")
        compose.setContent {
            val scope = rememberCoroutineScope()
            store = remember { NewRuntimeStore(object : RuntimeCreationTransport {
                override suspend fun create(deviceId: String, provider: String, instanceId: String, label: String): CreatedRuntime {
                    creates++; return CreatedRuntime(instanceId, "created", label)
                }
                override suspend fun createCustomAcp(deviceId: String, label: String, draft: CustomAcpDraft): String = error("Not added here")
                override suspend fun discard(deviceId: String, instanceId: String) { deletes++ }
            }, scope, device, { emptyList() }, { true }, {}, { finished = true }) }
            val selection = remember { RuntimeSelections.Selection("synthetic", "507f1f77bcf86cd799439011") }
            val setup = remember { RuntimeSetupStore(object : RuntimeTransport {
                override suspend fun catalog() = listOfNotNull(store.runtime)
                override suspend fun start(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun login(runtimeId: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun code(runtimeId: String, attemptId: String, code: String): RuntimeLogin = error("No external provider in fixture")
                override suspend fun cancel(runtimeId: String, attemptId: String) = Unit
            }, scope, { true }, { false }, selection, {}, loginAllowed = { true }, useSelectedRuntime = false) }
            NuphosTheme { Surface(Modifier.fillMaxSize()) { NewRuntimeSheet(store, setup) } }
        }
        compose.onNodeWithTag("new-runtime-provider-codex").assertIsDisplayed()
        shot("new-runtime-providers.png")
        compose.onNodeWithTag("new-runtime-provider-pi").performScrollTo().assertIsDisplayed()
        shot("new-runtime-providers-more.png")
        // Oh My Pi is the last provider, below the fold.
        compose.onNodeWithTag("new-runtime-provider-omp").performScrollTo().assertIsDisplayed()
        shot("new-runtime-providers-omp.png")
        compose.onNodeWithTag("new-runtime-provider-codex").performScrollTo().performClick()
        compose.onNodeWithTag("new-runtime-name").assertTextContains("Codex")
        shot("new-runtime-name.png")
        compose.onNodeWithTag("new-runtime-continue").performClick()
        compose.waitUntil { store.runtime != null }
        compose.waitForIdle()
        shot("new-runtime-sign-in.png")
        compose.runOnIdle { assertEquals(1, creates) }
        compose.onNodeWithContentDescription(InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.agent_close_runtime_picker)).performClick()
        compose.waitUntil { finished }
        compose.runOnIdle { assertEquals(1, deletes) }
    }
}
