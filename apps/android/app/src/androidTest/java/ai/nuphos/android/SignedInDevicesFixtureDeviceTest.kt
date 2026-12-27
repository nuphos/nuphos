package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.ConnectedTool
import ai.nuphos.android.model.ConnectedTools
import ai.nuphos.android.model.SignInSession
import ai.nuphos.android.model.SignInSessions
import ai.nuphos.android.ui.profile.ConnectedToolsState
import ai.nuphos.android.ui.profile.DevicesLoad
import ai.nuphos.android.ui.profile.DevicesNotice
import ai.nuphos.android.ui.profile.DevicesPage
import ai.nuphos.android.ui.profile.SignedInDevicesContent
import ai.nuphos.android.ui.profile.ToolsLoad
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant

/** Synthetic sessions only (RFC 5737 addresses); no account or network. */
@RunWith(AndroidJUnit4::class)
class SignedInDevicesFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val now = Instant.parse("2026-10-26T12:00:00Z")
    private val sessions = SignInSessions.sorted(listOf(
        SignInSession("6a0000000000000000000002", lastUsedAt = "2026-10-26T10:00:00Z", city = "Taipei", country = "TW", ip = "198.51.100.7", client = "nuphos-desktop/0.95.0"),
        SignInSession("6a0000000000000000000003", lastUsedAt = "2026-10-23T08:00:00Z", city = "Tokyo", country = "JP", ip = "192.0.2.44",
            userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"),
        SignInSession("6a0000000000000000000001", current = true, lastUsedAt = "2026-10-26T12:00:00Z", city = "Taipei", country = "TW", ip = "203.0.113.24", client = "nuphos-android/1.4.0"),
        SignInSession("6a0000000000000000000004", lastUsedAt = "2026-10-14T02:00:00Z", city = "Singapore", country = "SG", ip = "203.0.113.80", client = "nuphos-ios/1.6.0"),
        SignInSession("6a0000000000000000000005", lastUsedAt = "2026-08-20T02:00:00Z", ip = "192.0.2.10", userAgent = "node"),
        // A claimed version is never shown, so this reads "Nuphos Desktop".
        SignInSession("6a0000000000000000000007", lastUsedAt = "2026-10-25T02:00:00Z", city = "Amsterdam", country = "NL", ip = "192.0.2.77", client = "nuphos-desktop/1.verify-at.evil-phish.com"),
        // A made-up client name is never shown.
        SignInSession("6a0000000000000000000006", lastUsedAt = "2026-07-01T02:00:00Z", country = "US", ip = "198.51.100.150", client = "Nuphos Security: call +1 555 0100"),
    ))
    private val tools = listOf(
        ConnectedTool("a", "Claude Code", local = true, connectedAt = "2026-10-02T09:00:00Z", lastUsedAt = "2026-10-26T09:00:00Z"),
        ConnectedTool("b", "ChatGPT", host = "chatgpt.com", connectedAt = "2026-09-14T09:00:00Z", lastUsedAt = "2026-10-24T09:00:00Z"),
        ConnectedTool("c", null, lastUsedAt = "2026-10-12T09:00:00Z"),
    )
    private val calls = mutableListOf<String>()
    private var dark by mutableStateOf(false)
    private var load by mutableStateOf<DevicesLoad>(DevicesLoad.Ready(sessions))
    private var state by mutableStateOf(ConnectedToolsState())

    private fun ready(tools: List<ConnectedTool>) = ToolsLoad.Ready(ConnectedTools.rows(tools, now))

    private fun render(load: DevicesLoad, tools: ConnectedToolsState = ConnectedToolsState(ready(this.tools))) {
        this.load = load
        state = tools
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Surface(Modifier.fillMaxSize(), color = NuphosTheme.colors.canvas) {
                    Column(Modifier.systemBarsPadding().padding(top = 16.dp)) {
                        DevicesPage("Devices & AI tools", { calls += "back" }) {
                            SignedInDevicesContent(
                                load = this@SignedInDevicesFixtureDeviceTest.load, busy = false, notice = null, tools = state, now = now,
                                onSignOut = { calls += it?.id ?: "others" },
                                onSignInAgain = { calls += "signInAgain" },
                                onRetry = { calls += "retry" },
                                onDisconnect = { calls += "disconnect ${it.id}" },
                                onRetryTools = { calls += "retryTools" },
                            )
                        }
                    }
                }
            }
        }
    }

    /** Brings the AI tools to the top of what is on screen. */
    private fun scrollToTools() { compose.onNodeWithTag("devices-content").performTouchInput { swipeUp() }; compose.waitForIdle() }

    @Test fun listsThisDeviceFirstAndAsksBeforeSigningOut() {
        render(DevicesLoad.Ready(sessions))
        compose.onNodeWithText("This device").assertIsDisplayed()
        compose.onNodeWithText("Nuphos for Android").assertIsDisplayed()
        compose.onNodeWithText("Taipei, TW · 203.0.113.24").assertIsDisplayed()
        compose.onNodeWithText("Active now").assertIsDisplayed()
        compose.onNodeWithText("Chrome on macOS").assertIsDisplayed()
        compose.onNodeWithText("Web sign-in (nuphos.ai)").assertIsDisplayed()
        compose.onNodeWithText("Nuphos Security", substring = true).assertDoesNotExist()
        compose.onNodeWithText("evil-phish", substring = true).assertDoesNotExist()
        compose.onNodeWithText("0.95.0", substring = true).assertDoesNotExist()
        compose.onAllNodesWithText("Sign out").assertCountEquals(sessions.size - 1)
        capture("list")

        compose.onAllNodesWithText("Sign out")[0].performClick()
        compose.onNodeWithText("Sign out Nuphos Desktop?").assertIsDisplayed()
        capture("confirm")
        compose.onNodeWithTag("devices-confirm-cancel").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("devices-confirm").fetchSemanticsNodes().isEmpty() }
        assertEquals(emptyList<String>(), calls)

        // A red row of its own, as iOS's destructive List button; the sheet asks before acting.
        compose.onNodeWithText("Sign out all other devices").performScrollTo().performClick()
        compose.onNodeWithText("Sign out all other devices?").assertIsDisplayed()
        compose.onNodeWithText("Every device except this one will need to sign in again. Connected AI tools stay connected.").assertIsDisplayed()
        compose.onNodeWithTag("devices-confirm-action").performClick()
        assertEquals(listOf("others"), calls)
    }

    @Test fun signInFromBeforeSessionsAsksToSignInAgain() {
        render(DevicesLoad.SignInAgain)
        compose.onNodeWithText("Sign in again to manage your devices.").assertIsDisplayed()
        compose.onNodeWithText("Couldn’t load", substring = true).assertDoesNotExist()
        // Such a sign-in may not read the AI tools either.
        compose.onNodeWithText("Connected AI tools").assertDoesNotExist()
        capture("legacy")
        compose.onNodeWithText("Sign out and sign in again").performClick()
        assertEquals(listOf("signInAgain"), calls)
    }

    @Test fun listsConnectedToolsAndAsksBeforeDisconnecting() {
        render(DevicesLoad.Ready(sessions.take(2)))
        compose.onNodeWithTag("account-page-title").assertTextEquals("Devices & AI tools")
        compose.onNodeWithText("Connected AI tools stay connected.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Connected AI tools").performScrollTo().assertIsDisplayed()
        capture("tools-list")
        for (text in listOf("Claude Code", "Runs on a computer", "ChatGPT", "chatgpt.com", "Unnamed tool", "Connection date unknown")) {
            compose.onNodeWithText(text).performScrollTo().assertIsDisplayed()
        }
        compose.onNodeWithTag("tool-disconnect-b").performScrollTo().performClick()
        compose.onNodeWithText("Disconnect ChatGPT?").assertIsDisplayed()
        capture("tools-confirm")
        compose.onNodeWithTag("devices-confirm-cancel").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("devices-confirm").fetchSemanticsNodes().isEmpty() }
        assertEquals(emptyList<String>(), calls)

        compose.onNodeWithTag("tool-disconnect-b").performClick()
        compose.onNodeWithTag("devices-confirm-action").performClick()
        assertEquals(listOf("disconnect b"), calls)

        // One at a time.
        state = state.copy(disconnecting = "b")
        compose.onNodeWithText("Disconnecting…").performScrollTo().assertIsDisplayed()
        for (id in listOf("a", "b", "c")) compose.onNodeWithTag("tool-disconnect-$id").assertIsNotEnabled()
        capture("tools-busy")

        state = state.without("b").copy(disconnecting = null, notice = DevicesNotice("Disconnected ChatGPT"))
        compose.onNodeWithText("ChatGPT").assertDoesNotExist()
        compose.onNodeWithTag("tools-notice").performScrollTo().assertTextEquals("Disconnected ChatGPT")
    }

    @Test fun tellsApartToolsWithTheSameName() {
        render(DevicesLoad.Ready(sessions.take(1)), ConnectedToolsState(ready(listOf(
            tools[0].copy(connectedAt = "2026-10-02T09:12:00Z"),
            tools[0].copy(id = "d", connectedAt = "2026-10-02T15:40:00Z", lastUsedAt = "2026-10-21T09:00:00Z"),
        ))))
        compose.onAllNodesWithText("Claude Code").assertCountEquals(2)
        scrollToTools()
        capture("tools-same-name")
        compose.onNodeWithTag("tool-disconnect-d").performScrollTo().performClick()
        compose.onNodeWithTag("devices-confirm-action").performClick()
        assertEquals(listOf("disconnect d"), calls)
    }

    @Test fun saysWhenThereAreNoToolsAndWhenAListDidNotLoad() {
        render(DevicesLoad.Ready(sessions.take(1)), ConnectedToolsState(ready(emptyList())))
        compose.onNodeWithText("No connected AI tools").assertIsDisplayed()
        // Alone, there is no other device to sign out.
        compose.onNodeWithText("Sign out all other devices").assertDoesNotExist()
        capture("tools-empty")

        // Each list has its own Retry.
        load = DevicesLoad.Ready(sessions.take(1)); state = ConnectedToolsState(ToolsLoad.Failed)
        compose.onNodeWithText("Couldn’t load your connected AI tools.").assertIsDisplayed()
        capture("tools-load-failed")
        compose.onNodeWithText("Retry").performClick()
        load = DevicesLoad.Failed; state = ConnectedToolsState(ready(tools))
        compose.onNodeWithText("Couldn’t load your signed-in devices.").assertIsDisplayed()
        compose.onNodeWithText("Claude Code").assertIsDisplayed()
        compose.onNodeWithText("Retry").performClick()
        assertEquals(listOf("retryTools", "retry"), calls)

        load = DevicesLoad.Ready(sessions.take(1))
        state = state.copy(notice = DevicesNotice("Couldn’t disconnect ChatGPT. Try again.", failed = true))
        compose.onNodeWithTag("tools-notice").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("ChatGPT").assertExists()
        capture("tools-disconnect-failed")

        // A backend without the list.
        state = ConnectedToolsState(ToolsLoad.Hidden)
        compose.onNodeWithText("Connected AI tools").assertDoesNotExist()
    }

    /** In both themes, into the run's additional test output, which CI uploads with the report. */
    private fun capture(name: String) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { java.io.File(it) }
            ?: java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "signed-in-devices-evidence")
        dir.mkdirs()
        for (theme in listOf(false, true)) {
            dark = theme
            compose.waitForIdle()
            // Dialog windows animate outside Compose's clock; let them settle.
            Thread.sleep(1000)
            val bitmap = instrumentation.uiAutomation.takeScreenshot()
            java.io.File(dir, "signed-in-devices-$name-${if (theme) "dark" else "light"}.png").outputStream()
                .use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
        dark = false
        compose.waitForIdle()
    }
}
