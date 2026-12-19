package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.chat.CredentialPickerSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The pickers lead with an All credentials / All computers switch, as on iOS (#6101): unticking one
 * turns All off, and the switch turns it back on. Synthetic catalog, no workspace or account writes.
 */
@RunWith(AndroidJUnit4::class)
class AllSwitchPickerDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val store = AgentStore("synthetic-no-credentials", instrumentation.targetContext)
    private val catalog = CredentialCatalog(JsonValue.parse("""{
        "devices":[{"deviceId":"mac","label":"Demo MacBook","platform":"darwin","available":true}],
        "awsRoles":[{"roleId":"cloud","accountAlias":"Demo AWS"},{"roleId":"later","accountAlias":"Demo AWS added later"}]
    }""")!!)

    @Test fun aNarrowedAllCanBeTurnedBackOnLight() = narrowedAll(false)
    @Test fun aNarrowedAllCanBeTurnedBackOnDark() = narrowedAll(true)
    @Test fun computersPickerHasAllComputersSwitchLight() = computersSwitch(false)
    @Test fun computersPickerHasAllComputersSwitchDark() = computersSwitch(true)

    private fun narrowedAll(dark: Boolean) {
        var selection by mutableStateOf(CredentialSelection(JsonValue.parse(
            """{"awsRoleIds":["cloud"],"deviceIds":["mac"],"allCredentials":true,"allDevices":true}""")!!))
        sheet(dark) { CredentialPickerSheet(selection, { selection = it }, {}) }
        compose.onNodeWithText("All credentials").assertIsOn()
        compose.onNodeWithText("Includes credentials added later.").assertExists()
        compose.onNodeWithText("Demo AWS").assertDoesNotExist()
        shot(dark, "credentials-all-on")
        // Off shows the list, every usable one ticked, as iOS setAll.
        compose.onNodeWithText("All credentials").performClick().assertIsOff()
        compose.onNodeWithText("Demo AWS added later").assertExists()
        compose.runOnIdle {
            assertFalse(selection.allCredentials)
            assertEquals(setOf("cloud", "later"), selection.ids["awsRoleIds"])
            assertTrue("Computers keep their own All", selection.allDevices)
        }
        shot(dark, "credentials-all-off")
        // Unticking one narrows the selection; the switch turns All back on.
        compose.onNodeWithText("Demo AWS added later").performClick()
        compose.runOnIdle { assertNull(selection.json["allCredentials"]) }
        compose.onNodeWithText("All credentials").performClick().assertIsOn()
        compose.onNodeWithText("Demo AWS").assertDoesNotExist()
        compose.runOnIdle {
            assertEquals(JsonValue.Bool(true), selection.json["allCredentials"])
            assertEquals(setOf("cloud", "later"), selection.ids["awsRoleIds"])
        }
    }

    private fun computersSwitch(dark: Boolean) {
        var selection by mutableStateOf(CredentialSelection(JsonValue.parse("""{"awsRoleIds":["cloud"]}""")!!))
        sheet(dark) { CredentialPickerSheet(selection, { selection = it }, {}, computersOnly = true) }
        compose.onNodeWithText("All computers").assertIsOff()
        compose.onNodeWithText("Demo MacBook").assertExists()
        compose.onNodeWithText("Select all").assertExists()
        shot(dark, "computers-all-off")
        compose.onNodeWithText("All computers").performClick().assertIsOn()
        compose.onNodeWithText("Includes computers added later.").assertExists()
        compose.onNodeWithText("Demo MacBook").assertDoesNotExist()
        compose.onNodeWithText("Select all").assertDoesNotExist()
        compose.runOnIdle {
            assertEquals(JsonValue.Bool(true), selection.json["allDevices"])
            assertEquals(setOf("mac"), selection.ids["deviceIds"])
            assertNull("All computers leaves credentials alone", selection.json["allCredentials"])
        }
        shot(dark, "computers-all-on")
    }

    @Test fun composerChipsReadAll() {
        val selection = CredentialSelection(JsonValue.parse("""{"awsRoleIds":["cloud"],"allCredentials":true,"allDevices":true}""")!!)
        sheet(false) { ChatComposer(isStreaming = false, onSend = { true }, showControls = true, selection = selection, onSelectionChange = {}) }
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        compose.openComposerSettings("composer-setting-credentials")
        compose.onNodeWithTag("composer-setting-credentials").assert(hasText("All credentials")).assertIsDisplayed()
        compose.onNodeWithTag("composer-setting-computers").assert(hasText("All computers")).assertIsDisplayed()
    }

    private fun sheet(dark: Boolean, content: @Composable () -> Unit) {
        @Suppress("UNCHECKED_CAST")
        val cache = AgentStore::class.java.getDeclaredField("credentials\$delegate").also { it.isAccessible = true }.get(store) as MutableState<ai.nuphos.android.model.CredentialDraft>
        compose.runOnIdle { cache.value = ai.nuphos.android.model.CredentialDraft(catalog = catalog) }
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, ai.nuphos.android.ui.LocalAuthSession provides (instrumentation.targetContext.applicationContext as NuphosApplication).authSession) {
                    content()
                }
            }
        }
    }

    @After fun dispose() { compose.runOnIdle { store.disposeForConsent() } }

    private fun shot(dark: Boolean, step: String) {
        compose.waitForIdle()
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        try {
            File(instrumentation.targetContext.filesDir, "all-switch-${if (dark) "dark" else "light"}-$step.png").outputStream()
                .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        } finally { bitmap.recycle() }
    }
}
