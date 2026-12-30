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
import ai.nuphos.android.ui.connectors.ConnectedEntry
import ai.nuphos.android.ui.connectors.ConnectorsPage
import ai.nuphos.android.ui.connectors.rememberConnectorsNavigation
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.platform.testTag
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.launch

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
    /** Holds the inventory read until completed, to show the catalog before the team's list is in. */
    private var gate: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    private val transport = ConnectorTransport { method, _, path, _, _ ->
        requests.add("$method:$path")
        if (path == "connectors") gate?.await()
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
                            Box(Modifier.widthIn(max = 320.dp)) { Page() }
                        }
                    } else Page()
                }
            }
        }
    }
    /**
     * The catalog framed under a header with its "N connected" entry, in a [Box] as the Profile and dock
     * hosts place it, so the connected list and a service's accounts push over the whole page, header included.
     */
    @androidx.compose.runtime.Composable
    private fun Page() {
        val navigation = rememberConnectorsNavigation()
        Box(Modifier.fillMaxSize().testTag("connectors-fixture-root")) {
            ConnectorsPage(navigation) { catalog ->
                Column(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxWidth()) { Box(Modifier.align(androidx.compose.ui.Alignment.CenterEnd)) { ConnectedEntry(navigation) } }
                    Box(Modifier.weight(1f)) { catalog() }
                }
            }
        }
    }

    private val hint = "A team administrator can connect cloud accounts and integrations."
    private fun connectedPage() = hasAnyAncestor(hasTestTag("connector-connected-list"))
    private fun detailPage() = hasAnyAncestor(hasTestTag("connector-detail-list"))
    private fun mainList() = compose.onNodeWithTag("connector-catalog-list")

    @Test fun inventoryRetryThenEmptyUsesActualButtons() {
        fail = true
        render()
        compose.onNodeWithText("Could not load connectors. Try again.").assertIsDisplayed()
        capture("12-connector-load-error")
        fail = false
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        compose.onNodeWithTag("connectors-connected-entry").assertTextEquals("0 connected").performClick()
        compose.onNode(hasText("No connectors yet") and connectedPage()).assertIsDisplayed()
        capture("13-connector-retry-empty")
        assertTrue(requests.all { it == "GET:connectors" })
    }
    /** Before the team's list is in, team rows are not read as unbound: a spinner stands in and nothing is counted. */
    @Test fun teamRowsWaitForTheInventory() {
        response = """{"aws":[{"id":"fixture-aws","label":"Fixture AWS"}]}"""
        render(own = true)
        awaitOwn()
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        gate = kotlinx.coroutines.CompletableDeferred()
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main).launch { store.select(Team("fixture-team-2", role = "ADMINISTRATOR")) }
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loading }
        // The spinner stands where the team rows go, below the member's own rows.
        mainList().performScrollToNode(hasTestTag("connector-team-loading"))
        compose.onNodeWithTag("connector-team-loading").assertIsDisplayed()
        compose.onNodeWithTag("team-aws").assertDoesNotExist()
        compose.onNodeWithTag("connectors-connected-entry").assertDoesNotExist()
        capture("catalog-team-loading")
        gate?.complete(Unit)
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        compose.onNodeWithTag("connector-team-loading").assertDoesNotExist()
        mainList().performScrollToNode(hasTestTag("team-aws"))
        compose.onNodeWithTag("team-aws-status", useUnmergedTree = true).assertTextEquals("Connected")
        compose.onNodeWithTag("connectors-connected-entry").assertIsDisplayed()
    }
    @Test fun allInventoryObjectSlotsAndDistinctZeaburIdentitiesRender() {
        response = """{"zeabur":[{"providerId":"p","zeaburId":"a","kind":"user","name":"Fixture user"},{"providerId":"p","zeaburId":"b","kind":"team","name":"Fixture team"}],"slack":{"installation":null,"linkedChannels":{"count":2}},"lark":{"installation":{"id":"l","tenantName":"Fixture Lark"}},"discord":{"configured":true,"installation":{"guildId":"g","guildName":"Fixture Discord"},"channels":[{"channelId":"c"}]}}"""
        render()
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        // Two Zeabur identities make one catalog row that counts them.
        mainList().performScrollToNode(hasTestTag("team-zeabur"))
        // A clickable row merges its text, so the row node itself carries it.
        compose.onNode(hasTestTag("team-zeabur") and hasText("2 accounts")).assertIsDisplayed()
        compose.onNodeWithTag("connectors-connected-entry").assertTextEquals("5 connected").performClick()
        compose.onNode(hasText("Fixture user") and connectedPage()).assertIsDisplayed()
        compose.onNode(hasText("Fixture team") and connectedPage()).assertIsDisplayed()
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Linked Slack channels"))
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Fixture Lark"))
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Fixture Discord"))
        compose.onNode(hasText("Fixture Discord") and connectedPage()).assertIsDisplayed()
        capture("14-connector-inventory-fixture")
        assertEquals(5, store.inventory.rows.size)
        assertTrue(requests.all { it == "GET:connectors" })
    }
    /** #6415: a member's unconnected team rows carry no pill and say an administrator connects them. */
    @Test fun memberSeesAdministratorHintAndNoTeamConnect() {
        render(admin = false)
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        mainList().performScrollToNode(hasTestTag("team-aws"))
        compose.onNode(hasTestTag("team-aws") and hasText(hint)).assertIsDisplayed()
        compose.onNodeWithTag("team-aws-status", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("team-aws").assertIsNotEnabled()
        compose.onNodeWithTag("connector-catalog-panel").assertDoesNotExist()
        assertTrue(requests.all { it == "GET:connectors" })
    }
    @Test fun adminFormMasksSecretValidatesThenVerifiesSavedBinding() {
        render()
        mainList().performScrollToNode(hasTestTag("team-notion"))
        compose.onNodeWithTag("team-notion-status", useUnmergedTree = true).assertTextEquals("Connect").performClick()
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
        mainList().performScrollToNode(hasTestTag("team-notion"))
        compose.onNodeWithTag("team-notion-status", useUnmergedTree = true).assertTextEquals("Connected")
        compose.onNode(hasTestTag("team-notion") and hasText("Fixture Notion")).assertIsDisplayed()
        assertEquals(1, requests.count { it == "POST:notion-integrations" })
        assertTrue(store.inventory.contains("notion", "fixture-binding"))
        capture("18-saved-binding-fixture")
    }
    @Test fun cancelFormClosesSheetAndKeepsInventoryWithoutPost() {
        render()
        mainList().performScrollToNode(hasTestTag("team-aws"))
        compose.onNodeWithTag("team-aws-status", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("connector-field-roleArn").performTextInput("arn:aws:iam::123456789012:role/Fixture")
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("connector-form-panel").assertDoesNotExist()
        compose.onNodeWithTag("team-aws-status", useUnmergedTree = true).assertTextEquals("Connect")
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
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        mainList().performScrollToNode(hasTestTag("team-notion"))
        compose.onNodeWithText(label).assertIsDisplayed()
        compose.onNodeWithTag("team-notion-status", useUnmergedTree = true).assertIsDisplayed()
        capture("21-compact-long-inventory-fixture")
        mainList().performScrollToNode(hasTestTag("team-azure"))
        compose.onNodeWithTag("team-azure-status", useUnmergedTree = true).performClick()
        // Expand the partially opened sheet before checking a field on a compact screen.
        compose.onNodeWithTag("connector-form-list").performTouchInput { swipeUp() }
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-field-subscriptionId"))
        compose.onNodeWithTag("connector-field-subscriptionId").assertIsDisplayed()
        capture("22-azure-form-large-text-fixture")
        compose.onNodeWithTag("connector-form-list").performScrollToNode(hasTestTag("connector-save"))
        capture("23-azure-form-actions-large-text-fixture")
        compose.onNodeWithText("Cancel").assertIsDisplayed().performClick()
        mainList().performScrollToNode(hasText(label))
        compose.onNodeWithText(label).assertIsDisplayed()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    @Test fun catalogSearchFiltersRowsWithoutStartingAuthorization() {
        render()
        compose.onNodeWithTag("connector-search").performTextInput("notion")
        compose.onNodeWithTag("team-notion").assertIsDisplayed()
        compose.onNodeWithTag("team-aws").assertDoesNotExist()
        compose.onNodeWithTag("connector-search").performTextReplacement("no-such-connector")
        compose.onNodeWithText("No connectors found").assertIsDisplayed()
        compose.onNodeWithContentDescription("Clear connector search").performClick()
        compose.onNodeWithTag("team-aws").assertExists()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    /** #6415: a category chip narrows the catalog to that category, personal and team rows alike; All restores it. */
    @Test fun categoryChipFiltersPersonalAndTeamRows() {
        response = visualInventory
        render(own = true)
        awaitOwn()
        compose.onNodeWithTag("connector-chip-all").assertIsSelected()
        compose.onNodeWithTag("connector-category-chips").performScrollToNode(hasTestTag("connector-chip-Source control"))
        compose.onNodeWithTag("connector-chip-Source control").performClick().assertIsSelected()
        compose.onNodeWithTag("personal-github").assertIsDisplayed()
        compose.onNodeWithTag("team-github").assertIsDisplayed()
        // Two GitHub rows: each says whose it is.
        compose.onNode(hasTestTag("personal-github") and hasText("My connections", substring = true)).assertIsDisplayed()
        compose.onNode(hasTestTag("team-github") and hasText("Shared with the team", substring = true)).assertIsDisplayed()
        compose.onNodeWithTag("team-aws").assertDoesNotExist()
        compose.onNodeWithTag("personal-gmail").assertDoesNotExist()
        capture("catalog-chip-source-control-light")
        compose.onNodeWithTag("connector-category-chips").performScrollToNode(hasTestTag("connector-chip-all"))
        compose.onNodeWithTag("connector-chip-all").performClick()
        compose.onNodeWithTag("team-aws").assertExists()
        assertTrue(requests.none { it.startsWith("POST:") || it.startsWith("DELETE:") })
    }

    /** The header counts each account and connection; its page lists My connections and Shared with the team. */
    @Test fun connectedEntryCountsAccountsAndOpensConnectedPage() {
        response = visualInventory
        googleClient = """{"clientId":"fixture"}"""
        render(own = true)
        awaitOwn()
        // ada-fixture on GitHub, this team's Gmail account, and four team connections.
        compose.onNodeWithTag("connectors-connected-entry").assertTextEquals("6 connected").performClick()
        compose.onNodeWithTag("connectors-connected-title").assertContentDescriptionEquals("6 connected")
        compose.onNode(hasText("My connections") and connectedPage()).assertIsDisplayed()
        compose.onAllNodes(hasText("Connected") and connectedPage() and isHeading()).onFirst().assertIsDisplayed()
        // Reconnect leads the connected services.
        val connected = compose.onAllNodes(hasTestTag("personal-gmail") and connectedPage()).fetchSemanticsNodes().single().boundsInRoot.top
        val github = compose.onAllNodes(hasTestTag("personal-github") and connectedPage()).fetchSemanticsNodes().single().boundsInRoot.top
        assertTrue(connected < github)
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Available"))
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Shared with the team"))
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Production cloud"))
        assertTrue(requests.none { it.startsWith("POST:") || it.startsWith("DELETE:") })
    }

    @Test fun longPressCopiesIdWithoutShowingTechnicalDetailsOrChangingBinding() {
        response = """{"notion":[{"id":"fixture-details","label":"Synthetic workspace","workspaceName":"Synthetic details"}]}"""
        render()
        compose.waitUntil(5000) { store.phase == ConnectorsStore.Phase.Loaded }
        mainList().performScrollToNode(hasTestTag("team-notion"))
        compose.onNodeWithTag("team-notion").performClick()
        compose.onNode(hasText("Synthetic workspace") and detailPage()).performTouchInput { longClick() }
        compose.onNodeWithText("Technical details").assertDoesNotExist()
        compose.onNode(hasText("ID: fixture-details", substring=true)).assertDoesNotExist()
        compose.onNode(hasText("Synthetic workspace") and detailPage()).assertIsDisplayed()
        compose.onNodeWithTag("connector-add-notion").assertExists()
        assertTrue(requests.all { it == "GET:connectors" })
    }

    private val visualInventory = """{"aws":[{"id":"synthetic-aws","alias":"Production cloud","accountId":"123456789012","roleArn":"arn:aws:iam::123456789012:role/SyntheticConnector"}],"gcp":[{"id":"synthetic-gcp","projectId":"Synthetic project with a long descriptive name","serviceAccountEmail":"connector@synthetic-project.example.invalid"}],"github":[{"id":"synthetic-github","accountLogin":"Synthetic organization","accountType":"Organization"}],"notion":[{"id":"synthetic-notion","label":"Synthetic workspace","workspaceName":"Product documents"}]}"""
    @Test fun visualCatalogLight() { response=visualInventory; googleClient="""{"clientId":"fixture"}"""; render(own=true); awaitOwn(); capture("catalog-light") }
    @Test fun visualCatalogDark() { response=visualInventory; googleClient="""{"clientId":"fixture"}"""; render(own=true, dark=true); awaitOwn(); capture("catalog-dark") }
    @Test fun visualCatalogMemberLight() { response=visualInventory; render(admin=false, own=true); awaitOwn(); mainList().performScrollToNode(hasTestTag("team-gcp")); capture("catalog-member-light") }
    @Test fun visualConnectedLight() { visualConnected(dark = false) }
    @Test fun visualConnectedDark() { visualConnected(dark = true) }
    @Test fun visualDetailLight() { visualDetail(dark = false) }
    @Test fun visualDetailDark() { visualDetail(dark = true) }
    @Test fun visualCatalogCompact() { response=visualInventory; render(admin=false, own=true, compact=true); awaitOwn(); capture("catalog-member-compact") }
    @Test fun visualLargeCatalogKeepsChipsSearchAndPillsReachable() {
        response=visualInventory
        render(dark=true,fontScale=2f,own=true)
        awaitOwn()
        val layouts=mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        // The text layout belongs to the entry's Text, which the clickable entry merges away.
        compose.onNode(hasText("connected", substring = true) and hasAnyAncestor(hasTestTag("connectors-connected-entry")), useUnmergedTree = true).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals(2f,layouts.single().layoutInput.density.fontScale,0.01f)
        compose.onNodeWithTag("connector-search").assertIsDisplayed()
        compose.onNodeWithTag("connector-chip-all").assertIsDisplayed()
        capture("catalog-dark-2x")
        mainList().performScrollToNode(hasTestTag("personal-github"))
        compose.onNodeWithTag("personal-github-status", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun visualDarkLargeFormKeepsCancelAndConnectReachable() {
        render(dark=true,fontScale=2f)
        mainList().performScrollToNode(hasTestTag("team-notion"))
        compose.onNodeWithTag("team-notion-status", useUnmergedTree = true).performClick()
        compose.onNodeWithText("Cancel").assertIsDisplayed()
        compose.onNodeWithTag("connector-save").performScrollTo().assertIsDisplayed()
        val layouts=mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNode(hasText("Notion") and hasAnyAncestor(hasTestTag("connector-form-panel"))).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals(2f,layouts.single().layoutInput.density.fontScale,0.01f)
        capture("form-dark-2x")
        assertTrue(requests.all { it == "GET:connectors" })
    }

    /** #6414 on #6415's detail page: a member disconnects their own account there, after confirming. */
    @Test fun memberDisconnectsOwnAccountFromDetailPage() {
        response = visualInventory
        render(admin = false, own = true)
        awaitOwn()
        mainList().performScrollToNode(hasTestTag("personal-github"))
        compose.onNodeWithTag("personal-github-status", useUnmergedTree = true).assertTextEquals("Connected")
        compose.onNodeWithTag("personal-github").performClick()
        compose.onNodeWithTag("connector-detail-title").assertContentDescriptionEquals("GitHub")
        compose.onNode(hasText("ada-fixture") and detailPage()).assertIsDisplayed()
        compose.onNodeWithTag("personal-connect-another-github").assertExists()
        compose.onNodeWithTag("personal-disconnect-own-github").performClick()
        compose.onNodeWithText("Disconnect GitHub").assertIsDisplayed()
        captureDialog("detail-disconnect-confirm-light")
        compose.onNodeWithTag("personal-disconnect-confirm").performClick()
        compose.waitUntil(5000) { "DELETE:personal-credentials/github?{connectionId=own-github}" in requests }
        compose.waitUntil(5000) { store.personalCredentials?.none { it.id == "own-github" } == true }
        // With no account left the page has nothing to manage and closes onto the catalog's Connect.
        compose.waitUntil(5000) { compose.onAllNodesWithTag("connector-detail-list").fetchSemanticsNodes().isEmpty() }
        mainList().performScrollToNode(hasTestTag("personal-github"))
        compose.onNodeWithTag("personal-github-status", useUnmergedTree = true).assertTextEquals("Connect")
        compose.onNodeWithTag("personal-github").assertIsEnabled()
        // A team connection nobody has added offers a member no Connect.
        mainList().performScrollToNode(hasTestTag("team-linode"))
        compose.onNodeWithTag("team-linode-status", useUnmergedTree = true).assertDoesNotExist()
    }
    @Test fun twoAccountsReadAsCountAndListOnDetailPage() {
        ownAccounts = """{"credentials":[{"id":"own-github","provider":"github","login":"ada-fixture","teamId":null},{"id":"own-github-2","provider":"github","login":"ada-work","teamId":null}]}"""
        render(own = true)
        awaitOwn()
        mainList().performScrollToNode(hasTestTag("personal-github"))
        // GitHub is also a team row, so its own row says whose it is.
        compose.onNode(hasTestTag("personal-github") and hasText("My connections · 2 accounts")).assertIsDisplayed()
        compose.onNodeWithTag("personal-github").performClick()
        compose.onNodeWithTag("personal-account-own-github").assertExists()
        compose.onNodeWithTag("personal-account-own-github-2").assertExists()
    }
    /** Desktop's rule: a Google account waits for the team's OAuth client; one already connected offers Reconnect. */
    @Test fun googleWithoutTeamClientSaysWhyAndKeepsConnectedAccount() {
        render(own = true)
        compose.waitUntil(5000) { store.personalCredentials != null && store.googleClientMissing }
        mainList().performScrollToNode(hasTestTag("personal-google-drive"))
        // Connect is the row's own action, so the row is what turns off.
        compose.onNodeWithTag("personal-google-drive").assertIsNotEnabled()
        compose.onNode(hasTestTag("personal-google-drive") and hasText("Needs a Google OAuth client in Team settings.")).assertExists()
        mainList().performScrollToNode(hasTestTag("personal-gmail"))
        compose.onNodeWithTag("personal-gmail-status", useUnmergedTree = true).assertTextEquals("Reconnect")
        // Reconnect differs from opening the row, so it stays a button TalkBack names with its service.
        compose.onNode(hasContentDescription("Reconnect Gmail")).assertIsEnabled()
        compose.onNodeWithTag("personal-gmail").performClick()
        compose.onNode(hasText("Reconnect required") and detailPage()).assertExists()
        compose.onNodeWithTag("personal-reconnect-own-gmail").assertExists()
    }

    private fun visualConnected(dark: Boolean) {
        response=visualInventory; googleClient="""{"clientId":"fixture"}"""
        render(own=true, dark=dark); awaitOwn()
        compose.onNodeWithTag("connectors-connected-entry").performClick()
        capture("connected-${if (dark) "dark" else "light"}")
        compose.onNodeWithTag("connector-connected-list").performScrollToNode(hasText("Shared with the team"))
        compose.onNodeWithTag("connector-connected-list").performTouchInput { swipeUp() }
        capture("connected-shared-${if (dark) "dark" else "light"}")
    }
    private fun visualDetail(dark: Boolean) {
        response=visualInventory; googleClient="""{"clientId":"fixture"}"""
        render(own=true, dark=dark); awaitOwn()
        mainList().performScrollToNode(hasTestTag("personal-gmail"))
        compose.onNodeWithTag("personal-gmail").performClick()
        capture("detail-${if (dark) "dark" else "light"}")
    }
    private fun awaitOwn() { compose.waitUntil(5000) { store.personalCredentials != null && store.phase == ConnectorsStore.Phase.Loaded } }
    private fun captureDialog(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureScreenshots") != "true") return
        compose.waitForIdle()
        val directory=File(compose.activity.getExternalFilesDir(null),"connector-parity-1149").apply { mkdirs() }
        val bitmap=compose.onAllNodes(isDialog()).onLast().captureToImage().asAndroidBitmap()
        File(directory,"$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }
    }
    /** The form sheet, else the topmost pushed page, else the catalog with its header. */
    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureScreenshots") != "true") return
        compose.mainClock.advanceTimeBy(600)
        compose.waitForIdle()
        val node=when {
            compose.onAllNodesWithTag("connector-form-list").fetchSemanticsNodes().isNotEmpty() -> compose.onNodeWithTag("connector-form-panel")
            compose.onAllNodes(isDialog()).fetchSemanticsNodes().isNotEmpty() -> compose.onAllNodes(isDialog()).onLast()
            else -> compose.onNodeWithTag("connectors-fixture-root")
        }
        val directory=File(compose.activity.getExternalFilesDir(null),"connector-parity-1149").apply { mkdirs() }
        val bitmap=node.captureToImage().asAndroidBitmap()
        File(directory,"$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) }
    }
}
