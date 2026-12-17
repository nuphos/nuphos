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
import ai.nuphos.android.ui.chat.CredentialPickerSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Monid in the credential picker, from the plan and from the team's own key: Clear and unticking both
 * send an explicit empty list, since the server reads a missing one as on. Synthetic catalog, no
 * workspace or account writes.
 */
@RunWith(AndroidJUnit4::class)
class MonidPickerDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val store = AgentStore("synthetic-no-credentials", instrumentation.targetContext)
    private val catalog = CredentialCatalog(JsonValue.parse("""{
        "devices":[{"deviceId":"mac","label":"Demo MacBook","platform":"darwin","available":true}],
        "awsRoles":[{"roleId":"cloud","accountAlias":"Demo AWS"}],
        "managedConnectors":[{"id":"monid","label":"Monid","status":"included","includedUsd":5,"spentUsd":0.42}],
        "monidIntegrations":[{"integrationId":"own","label":"Acme Monid","vaultItemName":"Monid key"}]
    }""")!!, CredentialCatalog.NEW_CONVERSATION_PROVIDERS)
    // A conversation that never set Monid, so its agent can use the plan's.
    private val stored = CredentialSelection(JsonValue.parse("""{"awsRoleIds":["cloud"],"deviceIds":["mac"]}""")!!).reaching(catalog)
    private val none = JsonValue.Arr(emptyList())

    @Test fun clearingCredentialsTurnsMonidOffLight() = clearing(false)
    @Test fun clearingCredentialsTurnsMonidOffDark() = clearing(true)

    private fun clearing(dark: Boolean) {
        var selection by mutableStateOf(stored)
        sheet(dark) { CredentialPickerSheet(selection, { selection = it }, {}, credentialsOnly = true) }
        shot(dark, "on")
        compose.onNodeWithText("Clear").performClick()
        compose.runOnIdle {
            assertEquals("Clear sends Monid as none", none, selection.json["managedConnectorIds"])
            assertEquals("Computers stay", setOf("mac"), selection.ids["deviceIds"])
        }
        shot(dark, "cleared")
    }

    @Test fun clearingTheWholeSheetTurnsMonidOffToo() {
        var selection by mutableStateOf(stored)
        sheet(false) { CredentialPickerSheet(selection, { selection = it }, {}) }
        compose.onNodeWithText("Clear").performClick()
        compose.runOnIdle {
            assertEquals("Clear sends Monid as none", none, selection.json["managedConnectorIds"])
            assertEquals(none, selection.json["deviceIds"])
        }
    }

    @Test fun untickingMonidTurnsItOff() {
        var selection by mutableStateOf(stored)
        sheet(false) { CredentialPickerSheet(selection, { selection = it }, {}, credentialsOnly = true) }
        compose.onNodeWithTag("credential-label-monid", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Acme Monid", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Vault · Monid key", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("credential-label-monid", useUnmergedTree = true).performClick()
        compose.runOnIdle {
            assertEquals(none, selection.json["managedConnectorIds"])
            assertEquals("Other credentials stay", setOf("cloud"), selection.ids["awsRoleIds"])
        }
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
            File(instrumentation.targetContext.filesDir, "monid-picker-${if (dark) "dark" else "light"}-$step.png").outputStream()
                .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        } finally { bitmap.recycle() }
    }
}
