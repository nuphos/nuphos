package ai.nuphos.android

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SessionConfigState
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.PermissionMode
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ModelSettingsStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The composer's one settings chip and its popover (#7585, after iOS #7494): every setting is a row,
 * Effort/Fast and Permissions change in place, and a row that opens a picker closes the popover
 * first. Synthetic fixture only: a cached catalog and in-memory model settings, no network.
 */
@RunWith(AndroidJUnit4::class)
class ComposerSettingsFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val store = AgentStore("synthetic-no-credentials", context)

    @After fun dispose() { compose.runOnIdle { store.disposeForConsent() } }

    private fun config(effort: String) = SessionConfigState(
        status = "ready",
        options = listOf(
            SessionConfigState.Option("model", "Model", "model", "fixture-model",
                listOf(SessionConfigState.Choice("fixture-model", "Fixture Model"))),
            SessionConfigState.Option("effort", "Effort", "effort", effort,
                listOf(SessionConfigState.Choice("low", "Low"), SessionConfigState.Choice("high", "High"))),
        ),
    )

    private fun popoverClosed() = compose.waitUntil(5_000) {
        compose.onAllNodesWithTag("composer-setting-computers").fetchSemanticsNodes().isEmpty()
    }

    @Test fun oneChipOpensEverySettingAndRowsChangeInPlace() {
        val catalog = CredentialCatalog(JsonValue.parse("""{
            "devices":[{"deviceId":"demo-mac","label":"Demo MacBook","platform":"darwin"}],
            "awsRoles":[{"roleId":"aws","accountAlias":"Demo AWS"}]
        }""")!!)
        compose.runOnIdle { store.seedCredentialCatalog(catalog) }
        var selection by mutableStateOf(CredentialSelection(JsonValue.parse("""{"deviceIds":[],"awsRoleIds":[]}""")!!))
        var mode by mutableStateOf(PermissionMode.Auto)
        val writes = mutableListOf<Pair<String, String>>()
        var effort = "low"
        val settings = ModelSettingsStore(
            isCurrent = { true },
            writable = { true },
            streaming = { false },
            read = { config(effort) },
            write = { id, value -> writes += id to value; effort = value; config(effort) },
        )
        var runtimeTaps = 0
        compose.setContent {
            LaunchedEffect(settings) { settings.refresh() }
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides (InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication).authSession) {
                    Box(Modifier.widthIn(max = 320.dp)) {
                        ChatComposer(
                            isStreaming = false,
                            onSend = { true },
                            showControls = true,
                            agentProvider = "codex",
                            agentLabel = "Codex · Demo MacBook",
                            onChooseAgent = { runtimeTaps++ },
                            modelSettings = settings,
                            selection = selection,
                            onSelectionChange = { selection = it },
                            mode = mode,
                            onModeChange = { mode = it },
                        )
                    }
                }
            }
        }
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Fixture Model", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        androidx.test.espresso.Espresso.closeSoftKeyboard()

        // One chip, no chip per setting.
        compose.onNodeWithTag("composer-settings").assertIsDisplayed()
            .assert(hasContentDescription("Composer settings"))
            .assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.StateDescription,
                "Codex · Demo MacBook · Fixture Model"))
        listOf("runtime", "model", "credentials", "computers", "mode").forEach {
            compose.onNodeWithTag("composer-chip-$it").assertDoesNotExist()
        }

        compose.openComposerSettings("composer-setting-computers")
        compose.onNodeWithTag("composer-setting-runtime").assertTextContains("Codex · Demo MacBook")
        compose.onNodeWithTag("composer-setting-model").assertTextContains("Fixture Model")
        compose.onNodeWithTag("composer-setting-effort").assertTextContains("Low")
        compose.onNodeWithTag("composer-setting-permissions").assertTextContains(PermissionMode.Auto.title)
        compose.onNodeWithTag("composer-setting-credentials").assertTextContains("None")
        compose.onNodeWithTag("composer-setting-computers").assertTextContains("None")

        // Effort changes in place and the popover stays open.
        compose.onNodeWithTag("composer-setting-effort").performClick()
        compose.onNodeWithTag("popover-choice-high").performClick()
        compose.waitUntil(5_000) { writes.isNotEmpty() }
        assertEquals(listOf("effort" to "high"), writes)
        compose.waitUntil(5_000) {
            compose.onAllNodes(hasTestTag("composer-setting-effort") and hasText("High", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }

        // Permissions changes in place.
        compose.onNodeWithTag("composer-setting-permissions").performClick()
        compose.onNodeWithTag("popover-choice-${PermissionMode.Bypass.raw}").performClick()
        compose.runOnIdle { assertEquals(PermissionMode.Bypass, mode) }
        compose.onNodeWithTag("composer-setting-permissions").assertTextContains(PermissionMode.Bypass.title)

        // A row opens its picker once the popover has closed.
        compose.onNodeWithTag("composer-setting-computers").performClick()
        popoverClosed()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Demo MacBook").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Demo MacBook").performClick()
        compose.onNodeWithTag("computer-picker-done").performClick()
        compose.runOnIdle { assertEquals(setOf("demo-mac"), selection.ids["deviceIds"]) }

        // The change is there, and the row counts it, when the settings open again.
        compose.openComposerSettings("composer-setting-computers")
        compose.onNodeWithTag("composer-setting-computers").assertTextContains("1")

        compose.onNodeWithTag("composer-setting-runtime").performClick()
        popoverClosed()
        assertEquals(1, runtimeTaps)
    }

    /** An in-place change the runtime refuses says so on the Model row, whose sheet retries or cancels it. */
    @Test fun failedInPlaceChangeShowsOnTheModelRow() {
        val settings = ModelSettingsStore(
            isCurrent = { true },
            writable = { true },
            streaming = { false },
            read = { config("low") },
            write = { _, _ -> throw IllegalStateException("fixture write refused") },
        )
        compose.setContent {
            LaunchedEffect(settings) { settings.refresh() }
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides (InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication).authSession) {
                    Box(Modifier.widthIn(max = 320.dp)) {
                        ChatComposer(
                            isStreaming = false,
                            onSend = { true },
                            showControls = true,
                            agentProvider = "codex",
                            agentLabel = "Codex · Demo MacBook",
                            onChooseAgent = { },
                            modelSettings = settings,
                        )
                    }
                }
            }
        }
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Fixture Model", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        androidx.test.espresso.Espresso.closeSoftKeyboard()

        compose.openComposerSettings("composer-setting-effort")
        compose.onNodeWithTag("composer-setting-effort").performClick()
        compose.onNodeWithTag("popover-choice-high").performClick()
        compose.waitUntil(5_000) { settings.error != null }

        val notApplied = context.getString(R.string.composer_changes_not_applied)
        compose.onNodeWithTag("composer-setting-model").assertIsDisplayed()
            .assertTextContains("Fixture Model")
            .assertTextContains(notApplied)

        // The sheet behind the row is where the change is cancelled.
        compose.onNodeWithTag("composer-setting-model").performClick()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText(context.getString(R.string.composer_cancel_pending)).fetchSemanticsNodes().isNotEmpty()
        }
    }
}
