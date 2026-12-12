package ai.nuphos.android

import android.graphics.Bitmap
import android.view.View
import android.view.autofill.AutofillManager
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.activity.ComponentActivity
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.connectors.ConnectorsPage
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** Uses the Compose test Activity, synthetic stores, and a transport with no network implementation. */
@RunWith(AndroidJUnit4::class)
class ConnectorFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val requests = CopyOnWriteArrayList<String>()
    private lateinit var originalConfiguration: android.content.res.Configuration
    @org.junit.Before fun saveConfiguration() { originalConfiguration = android.content.res.Configuration(compose.activity.resources.configuration) }
    @org.junit.After fun restoreConfiguration() { compose.runOnIdle { compose.activity.resources.updateConfiguration(originalConfiguration, compose.activity.resources.displayMetrics) } }
    private var fail = false
    private var saved = false
    private var response = "{}"
    private val transport = ConnectorTransport { method, _, path, _, _ ->
        requests.add("$method:$path")
        if (fail) error("fixture unavailable")
        if (path == "google-oauth-client") return@ConnectorTransport JsonValue.parse(googleClient)!!
        if (method == "POST") {
            saved = true
            JsonValue.obj("id" to JsonValue.Str("fixture-binding"))
        } else if (saved) JsonValue.parse("""{"notion":[{"id":"fixture-binding","label":"Fixture Notion"}]}""")!!
        else JsonValue.parse(response)!!
    }
    private var googleClient = """{"clientId":null}"""
    private val ownGmail = """{"id":"own-gmail","provider":"gmail","login":"ada@example.com","teamId":"fixture-team","status":"reconnect_required"}"""
    private var ownAccounts = """{"credentials":[{"id":"own-github","provider":"github","login":"ada-fixture","teamId":null},$ownGmail]}"""
    /** The member's own accounts; a disconnect removes the GitHub one, as the backend would. */
    private val personal = PersonalCredentialTransport { method, path, _, query ->
        requests.add("$method:$path${if (query.isEmpty()) "" else "?" + query.toSortedMap()}")
        when (method) {
            "GET" -> JsonValue.parse(ownAccounts)!!
            "DELETE" -> { ownAccounts = """{"credentials":[$ownGmail]}"""; JsonValue.Null }
            else -> error("unexpected $method $path")
        }
    }
    private lateinit var store: ConnectorsStore
    private var fixtureAutofillManager: AutofillManager? = null
    private fun render(admin: Boolean = true, pending: ConnectorPending? = null, compact: Boolean = false, dark: Boolean = false, fontScale: Float = 1f, own: Boolean = false) {
        val scale = if (compact && fontScale == 1f) 1.3f else fontScale
        compose.runOnIdle { compose.activity.resources.updateConfiguration(android.content.res.Configuration(originalConfiguration).apply { this.fontScale = scale }, compose.activity.resources.displayMetrics) }
        val storage = object : ConnectorPendingStorage {
            override fun read() = pending
            override fun write(pending: ConnectorPending?) {}
        }
        // Without [own] the transport reaches no `/personal-credentials`, so My connections stays hidden.
        store = if (own) ConnectorsStore(transport, storage, now = { 0 }, personal = personal) else ConnectorsStore(transport, storage, now = { 0 })
        runBlocking { store.select(Team("fixture-team", role = if (admin) "ADMINISTRATOR" else "MEMBER")) }
        compose.setContent {
            val view = LocalView.current
            DisposableEffect(view) {
                fixtureAutofillManager = view.context.getSystemService(AutofillManager::class.java)
                fixtureAutofillManager?.cancel()
                val previous = view.importantForAutofill
                // Synthetic credentials must not enter the device password manager.
                view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
                onDispose {
                    fixtureAutofillManager?.cancel()
                    view.importantForAutofill = previous
                }
            }
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalConnectorsStore provides store) {
                    if (compact) {
                        val density = LocalDensity.current
                        CompositionLocalProvider(LocalDensity provides Density(density.density, scale)) {
                            Box(Modifier.widthIn(max = 320.dp)) { ConnectorsPage() }
                        }
                    } else ConnectorsPage()
                }
            }
        }
    }
    @Test fun inventoryRetryThenEmptyUsesActualButtons() {
        fail = true
        render()
        compose.onNodeWithText("Could not load connectors. Try again.").assertIsDisplayed()
        capture("12-connector-load-error")
        fail = false
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        compose.onNodeWithText("No connectors yet").assertIsDisplayed()
        capture("13-connector-retry-empty")
        assertTrue(requests.all { it == "GET:connectors" })
    }
    @Test fun allInventoryObjectSlotsAndDistinctZeaburIdentitiesRender() {
        response = """{"zeabur":[{"providerId":"p","zeaburId":"a","kind":"user","name":"Fixture user"},{"providerId":"p","zeaburId":"b","kind":"team","name":"Fixture team"}],"slack":{"installation":null,"linkedChannels":{"count":2}},"lark":{"installation":{"id":"l","tenantName":"Fixture Lark"}},"discord":{"configured":true,"installation":{"guildId":"g","guildName":"Fixture Discord"},"channels":[{"channelId":"c"}]}}"""
        render()
        compose.onNodeWithText("Fixture user").assertIsDisplayed()
        compose.onNodeWithText("Fixture team").assertIsDisplayed()
        compose.onNodeWithText("Linked Slack channels").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasText("Fixture Lark"))
        compose.onNodeWithText("Fixture Lark").assertIsDisplayed()
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasText("Fixture Discord"))
        compose.onNodeWithText("Fixture Discord").assertIsDisplayed()
        capture("14-connector-inventory-fixture")
        assertEquals(5, store.inventory.rows.size)
        assertTrue(requests.all { it == "GET:connectors" })
    }
    @Test fun memberSeesAdministratorHintAndCannotOpenAddCatalog() {
        render(admin = false)
        compose.onNodeWithTag("connector-catalog").assertDoesNotExist()
        compose.onNodeWithText("A team administrator can connect cloud accounts and integrations.").assertIsDisplayed()
        compose.onNodeWithTag("connector-add-aws").assertDoesNotExist()
        assertTrue(requests.all { it == "GET:connectors" })
    }
    @Test fun adminFormMasksSecretValidatesThenVerifiesSavedBinding() {
        render()
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasTestTag("connector-add-notion"))
        compose.onNodeWithTag("connector-add-notion").performClick()
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-save"))
        compose.onNodeWithTag("connector-save").performClick()
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-field-label"))
        compose.onNodeWithText("Label is required.").assertIsDisplayed()
        capture("16-form-validation")
        assertFalse(requests.any { it.startsWith("POST:") })
        compose.onNodeWithTag("connector-field-label").performTextInput("Fixture Notion")
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-field-token"))
        compose.onNodeWithTag("connector-field-token").performTextInput("synthetic-secret")
        compose.onNodeWithTag("connector-field-token").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        capture("17-form-masked-synthetic-secret")
        compose.runOnIdle { fixtureAutofillManager?.cancel() }
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-save"))
        compose.onNodeWithTag("connector-save").performClick()
        compose.waitUntil(5000) { store.notice == "Connector saved and verified." }
        compose.onNodeWithText("Fixture Notion").assertIsDisplayed()
        assertEquals(1, requests.count { it == "POST:notion-integrations" })
        assertTrue(store.inventory.contains("notion", "fixture-binding"))
        capture("18-saved-binding-fixture")
    }
    @Test fun cancelFormClosesSheetAndKeepsInventoryWithoutPost() {
        render()
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasTestTag("connector-add-aws"))
        compose.onNodeWithTag("connector-add-aws").performClick()
        compose.onNodeWithTag("connector-field-roleArn").performTextInput("arn:aws:iam::123456789012:role/Fixture")
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("connector-form-panel").assertDoesNotExist()
        compose.onNodeWithText("No connectors yet").assertIsDisplayed()
        assertFalse(requests.any { it.startsWith("POST:") })
    }
    @Test fun nativeBackCancelsPendingAuthorizationWithoutBinding() {
        render(pending = ConnectorPending("fixture-team", "linear", "abc", 1000))
        compose.onNodeWithText("Waiting for Linear authorization.").assertIsDisplayed()
        capture("19-pending-authorization-fixture")
        androidx.test.espresso.Espresso.pressBack()
        compose.waitUntil(5000) { store.pending == null }
        assertTrue(requests.contains("DELETE:linear-workspaces/start-oauth/abc"))
        assertFalse(requests.any { it.startsWith("POST:") })
        compose.onNodeWithText("Authorization canceled. Refreshed connectors show the current saved state.").assertIsDisplayed()
        capture("20-canceled-authorization-fixture")
    }

    @Test fun longInventoryAndCompactFormKeepActionsReachable() {
        val label = "Synthetic long connector label with several words for narrow layout review"
        response = """{"notion":[{"id":"fixture-long","label":"$label"}]}"""
        render(compact = true)
        compose.onNodeWithText(label).assertIsDisplayed()
        capture("21-compact-long-inventory-fixture")
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasTestTag("connector-add-azure"))
        compose.onNodeWithTag("connector-add-azure").performClick()
        // Expand the partially opened sheet before checking a field on a compact screen.
        compose.onNodeWithTag("connector-form-list").performTouchInput { swipeUp() }
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-field-subscriptionId"))
        compose.onNodeWithTag("connector-field-subscriptionId").assertIsDisplayed()
        capture("22-azure-form-large-text-fixture")
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-save"))
        capture("23-azure-form-actions-large-text-fixture")
        compose.onNodeWithText("Cancel").assertIsDisplayed().performClick()
        compose.onNodeWithText(label).assertIsDisplayed()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    @Test fun catalogSearchFiltersGroupedRowsWithoutStartingAuthorization() {
        render()
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        compose.onNodeWithTag("connector-search").performTextInput("notion")
        compose.onNodeWithTag("connector-add-notion").assertIsDisplayed()
        compose.onNodeWithTag("connector-add-aws").assertDoesNotExist()
        compose.onNodeWithTag("connector-search").performTextReplacement("no-such-connector")
        compose.onNodeWithText("No connectors found").assertIsDisplayed()
        compose.onNodeWithContentDescription("Clear connector search").performClick()
        compose.onNodeWithText("Done").performClick()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    @Test fun longPressCopiesIdWithoutShowingTechnicalDetailsOrChangingBinding() {
        response = """{"notion":[{"id":"fixture-details","label":"Synthetic workspace","workspaceName":"Synthetic details"}]}"""
        render()
        compose.onNodeWithText("Synthetic workspace").performTouchInput { longClick() }
        compose.onNodeWithText("Technical details").assertDoesNotExist()
        compose.onNode(hasText("ID: fixture-details", substring=true)).assertDoesNotExist()
        compose.onNodeWithText("Synthetic workspace").assertIsDisplayed()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    @Test fun formBackReturnsToFilteredCatalogWithoutPosting() {
        render()
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        compose.onNodeWithTag("connector-search").performTextInput("notion")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("connector-add-notion").performClick()
        compose.onNodeWithContentDescription("Back to Add connector").assertIsDisplayed()
        capture("parity-form-light")
        compose.onNodeWithContentDescription("Back to Add connector").performClick()
        compose.onNodeWithTag("connector-search").assertTextContains("notion")
        compose.onNodeWithTag("connector-add-notion").assertIsDisplayed()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    private val visualInventory = """{"aws":[{"id":"synthetic-aws","alias":"Production cloud","accountId":"123456789012","roleArn":"arn:aws:iam::123456789012:role/SyntheticConnector"}],"gcp":[{"id":"synthetic-gcp","projectId":"Synthetic project with a long descriptive name","serviceAccountEmail":"connector@synthetic-project.example.invalid"}],"github":[{"id":"synthetic-github","accountLogin":"Synthetic organization","accountType":"Organization"}],"notion":[{"id":"synthetic-notion","label":"Synthetic workspace","workspaceName":"Product documents"}]}"""
    @Test fun visualInventoryLightUsesGroupedCompactRows() { response=visualInventory; render(); capture("parity-inventory-light") }
    @Test fun visualInventoryDarkUsesCurrentThemeLogos() { response=visualInventory; render(dark=true); capture("parity-inventory-dark") }
    @Test fun visualCatalogLightGroupsSearchableRows() { render(); compose.onNodeWithTag("connector-catalog").performScrollTo().performClick(); capture("parity-catalog-light") }
    @Test fun visualCatalogDarkGroupsSearchableRows() { render(dark=true); compose.onNodeWithTag("connector-catalog").performScrollTo().performClick(); capture("parity-catalog-dark") }
    @Test fun visualLargeCatalogKeepsDoneAndSearchReachable() {
        render(dark=true,fontScale=2f)
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        val layouts=mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNode(hasText("Add connector") and hasAnyAncestor(hasTestTag("connector-catalog-panel"))).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals(2f,layouts.single().layoutInput.density.fontScale,0.01f)
        compose.onNodeWithText("Done").assertIsDisplayed()
        compose.onNodeWithTag("connector-search").assertIsDisplayed()
        capture("parity-catalog-dark-2x")
    }

    @Test fun visualDarkLargeFormKeepsBackCancelAndConnectReachable() {
        render(dark=true,fontScale=2f)
        compose.onNodeWithTag("connector-catalog").performScrollTo().performClick()
        compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasTestTag("connector-add-notion"))
        compose.onNodeWithTag("connector-add-notion").performClick()
        compose.onNodeWithContentDescription("Back to Add connector").assertIsDisplayed()
        compose.onNodeWithText("Cancel").assertIsDisplayed()
        compose.onNodeWithTag("connector-save").performScrollTo().assertIsDisplayed()
        val layouts=mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNode(hasText("Notion") and hasAnyAncestor(hasTestTag("connector-form-panel"))).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals(2f,layouts.single().layoutInput.density.fontScale,0.01f)
        capture("parity-form-dark-2x")
        assertTrue(requests.all { it == "GET:connectors" })
    }

    /** #6414: a member lists and disconnects their own account, and is told who adds team connectors. */
    @Test fun memberDisconnectsOwnAccountButCannotAddTeamConnector() {
        response = visualInventory
        render(admin = false, own = true)
        compose.waitUntil(5000) { store.personalCredentials != null }
        compose.onNodeWithText("My connections").assertIsDisplayed()
        compose.onNodeWithText("Connected as ada-fixture").assertIsDisplayed()
        compose.onNodeWithTag("personal-disconnect-own-github").performClick()
        compose.onNodeWithText("Disconnect GitHub").assertIsDisplayed()
        captureDialog("my-connections-disconnect-light")
        compose.onNodeWithTag("personal-disconnect-confirm").performClick()
        compose.waitUntil(5000) { "DELETE:personal-credentials/github?{connectionId=own-github}" in requests }
        compose.waitUntil(5000) { store.personalCredentials?.none { it.id == "own-github" } == true }
        compose.onNodeWithTag("personal-connect-github").assertIsDisplayed().assertIsEnabled()
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasText("Shared with the team"))
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasText("A team administrator can connect cloud accounts and integrations."))
        compose.onNodeWithTag("connector-catalog").assertDoesNotExist()
    }
    /** Desktop's rule: a Google account waits for the team's OAuth client; one already connected offers Reconnect. */
    @Test fun googleWithoutTeamClientSaysWhyAndKeepsConnectedAccount() {
        render(own = true)
        compose.waitUntil(5000) { store.personalCredentials != null && store.googleClientMissing }
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasTestTag("personal-connect-google-drive"))
        compose.onNodeWithTag("personal-connect-google-drive").assertIsNotEnabled()
        compose.onAllNodesWithText("Needs a Google OAuth client in Team settings.").onFirst().assertExists()
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasTestTag("personal-gmail"))
        compose.onNodeWithText("Reconnect").assertIsEnabled()
        compose.onNodeWithText(" · Reconnect required").assertExists()
    }
    @Test fun visualMyConnectionsAdminLight() { response=visualInventory; googleClient="""{"clientId":"fixture"}"""; render(own=true); awaitOwn(); capture("my-connections-admin-light"); captureShared("my-connections-admin-shared-light") }
    @Test fun visualMyConnectionsAdminDark() { response=visualInventory; googleClient="""{"clientId":"fixture"}"""; render(own=true, dark=true); awaitOwn(); capture("my-connections-admin-dark"); captureShared("my-connections-admin-shared-dark") }
    @Test fun visualMyConnectionsMemberLight() { response=visualInventory; render(admin=false, own=true); awaitOwn(); capture("my-connections-member-light"); captureShared("my-connections-member-shared-light") }
    @Test fun visualMyConnectionsMemberDark() { response=visualInventory; render(admin=false, own=true, dark=true); awaitOwn(); capture("my-connections-member-dark"); captureShared("my-connections-member-shared-dark") }
    @Test fun visualMyConnectionsMemberEmptyCompact() { render(admin=false, own=true, compact=true); awaitOwn(); capture("my-connections-member-compact"); captureShared("my-connections-member-empty-compact") }

    private fun awaitOwn() { compose.waitUntil(5000) { store.personalCredentials != null && store.phase == ConnectorsStore.Phase.Loaded } }
    private fun captureShared(name: String) {
        compose.onNodeWithTag("connector-inventory-list").performScrollToNode(hasText("Shared with the team"))
        compose.onNodeWithTag("connector-inventory-list").performTouchInput { swipeUp() }
        capture(name)
    }
    private fun captureDialog(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureScreenshots") != "true") return
        compose.waitForIdle()
        val directory=File(compose.activity.getExternalFilesDir(null),"connector-parity-1149").apply { mkdirs() }
        val bitmap=compose.onNode(isDialog()).captureToImage().asAndroidBitmap()
        File(directory,"$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }
    }
    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureScreenshots") != "true") return
        compose.mainClock.advanceTimeBy(600)
        compose.waitForIdle()
        val target=when {
            compose.onAllNodesWithTag("connector-form-list").fetchSemanticsNodes().isNotEmpty() -> "connector-form-panel"
            compose.onAllNodesWithTag("connector-catalog-list").fetchSemanticsNodes().isNotEmpty() -> "connector-catalog-panel"
            else -> "connector-inventory-list"
        }
        val directory=File(compose.activity.getExternalFilesDir(null),"connector-parity-1149").apply { mkdirs() }
        val bitmap=compose.onNodeWithTag(target).captureToImage().asAndroidBitmap()
        File(directory,"$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }
    }
}
