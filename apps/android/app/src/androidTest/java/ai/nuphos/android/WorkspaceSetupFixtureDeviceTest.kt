package ai.nuphos.android

import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.*
import ai.nuphos.android.ui.home.HomeScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.workspace.WorkspaceSetupSheet
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.builtins.ListSerializer
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** All responses are synthetic. Unknown requests fail; this client never opens a socket. */
@RunWith(AndroidJUnit4::class)
class WorkspaceSetupFixtureDeviceTest {
    private val compose = createAndroidComposeRule<MainActivity>()
    private val a = Team("507f1f77bcf86cd799439011", "Fixture Alpha", role = "ADMINISTRATOR", isOwner = true)
    private val b = Team("507f1f77bcf86cd799439012", "Fixture Beta", role = "EDITOR", isOwner = false)
    private val c = Team("507f1f77bcf86cd799439013", "Fixture Gamma", role = "EDITOR", isOwner = false)
    private val token = "workspace-synthetic-no-credentials"
    private val requests = CopyOnWriteArrayList<Request>()
    private val unexpected = CopyOnWriteArrayList<Request>()
    @Volatile private var memberships = emptyList<Team>()
    @Volatile private var pendingInvitation = false
    @Volatile private var discovered = listOf(b)
    @Volatile private var writeStatus = 201
    @Volatile private var discoveryStatus = 200
    @Volatile private var membershipStatus = 200
    @Volatile private var unknownWrite = false
    @Volatile private var release: CountDownLatch? = null
    private lateinit var app: NuphosApplication
    private lateinit var setup: WorkspaceSetupStore
    private lateinit var invitations: InvitationsStore
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private var sourceGeneration = 1L
    private var selected: Team? = null
    private var expired = 0
    private var savedAccess: Any? = null
    private lateinit var savedAuth: AuthSession
    private var savedLastTeam: String? = null
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>
    private val network = object : ExternalResource() {
        override fun before() {
            app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            // A fresh install would otherwise cover the first test with the notification prompt.
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
            savedAuth = app.authSession
            savedLastTeam = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).getString("nuphos.workspace.lastTeamId", null)
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                AiAccess.activate(token); AiAccess.grant(token)
                auth = AuthSession(app, app.tokenStore)
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
                state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request(); requests += request
                val path = request.url.encodedPath
                val create = request.method == "POST" && path == "/teams"
                val invitationsRead = request.method == "GET" && path == "/invitations"
                val accept = request.method == "POST" && path == "/invitations/inv1/accept"
                val join = request.method == "POST" && path == "/teams/discoverable/${b.id}/join"
                val teamRead = request.method == "GET" && path == "/teams"
                val discovery = request.method == "GET" && path == "/teams/discoverable"
                val favorites = request.method == "GET" && path in setOf("/teams/${a.id}/favorites", "/teams/${b.id}/favorites", "/teams/${c.id}/favorites")
                val consent = request.method == "GET" && path == "/auth/ai-consent"
                val connectors = request.method == "GET" && path in setOf("/teams/${a.id}/connectors", "/teams/${b.id}/connectors", "/teams/${c.id}/connectors")
                val history = request.method == "GET" && path == "/agent/conversations" && request.url.queryParameter("teamId") in setOf(a.id, b.id, c.id)
                val plans = request.method == "GET" && path == "/agent/plans" && request.url.queryParameter("teamId") in setOf(a.id, b.id, c.id)
                val mentions = request.method == "GET" && path == "/agent/channels/mentions" && request.url.queryParameter("teamId") in setOf(a.id, b.id, c.id)
                val members = request.method == "GET" && path in setOf("/teams/${a.id}/members", "/teams/${b.id}/members", "/teams/${c.id}/members")
                // Background reads the home composer makes. Writes stay unexpected.
                val backgroundRead = request.method == "GET" && (path == "/agent/credential-options" || path == "/agent/devices" || path.endsWith("/agent-runtimes/quota"))
                // What the pages read to know whether the workspace has a runtime yet.
                val runtimes = request.method == "GET" && path.matches(Regex("/teams/[a-f0-9]{24}/agent-runtimes"))
                if (!create && !join && !accept && !invitationsRead && !teamRead && !discovery && !favorites && !history && !consent && !connectors && !plans && !mentions && !members && !backgroundRead && !runtimes) unexpected += request
                var code = 200
                val body = when {
                    create || join -> {
                        release?.await(8, TimeUnit.SECONDS)
                        val target = if (join) b else a
                        if (writeStatus == 201 || writeStatus == 409) memberships = (memberships + target).distinctBy { it.id }
                        if (unknownWrite) throw IOException("Synthetic lost write receipt")
                        code = writeStatus
                        if (code == 201) """{"team":${Http.json.encodeToString(Team.serializer(), target)}}"""
                        else """{"error":{"code":"${if (code == 409) "already_member" else "fixture_denied"}","message":"fixture denial"}}"""
                    }
                    teamRead -> { code = membershipStatus; """{"teams":${Http.json.encodeToString(ListSerializer(Team.serializer()), memberships)}}""" }
                    discovery -> { code = discoveryStatus; """{"teams":${Http.json.encodeToString(ListSerializer(Team.serializer()), discovered)}}""" }
                    accept -> {
                        release?.await(8, TimeUnit.SECONDS)
                        pendingInvitation = false; memberships = (memberships + c).distinctBy { it.id }; "{}"
                    }
                    invitationsRead -> if (!pendingInvitation) """{"invitations":[]}""" else
                        """{"invitations":[{"id":"inv1","teamId":"${c.id}","team":{"id":"${c.id}","name":"${c.name}"},"inviteeEmail":"me@example.com","role":"EDITOR"}]}"""
                    consent -> """{"version":"2026-11-23","accepted":true}"""
                    connectors -> "{}"
                    favorites -> """{"entries":[],"revision":0}"""
                    history -> """{"conversations":[],"nextCursor":null}"""
                    plans -> """{"plans":[],"hasMore":false}"""
                    mentions -> """{"mentions":[]}"""
                    members -> """{"members":[]}"""
                    runtimes -> """{"runtimes":[{"id":"r1","provider":"codex","label":"Synthetic runtime","status":"active","kind":"external"}]}"""
                    else -> { code = 500; "{}" }
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                    .body(body.toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
            }
        }
        override fun after() {
            release?.countDown()
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (::setup.isInitialized) setup.close()
                if (::invitations.isInitialized) invitations.close()
                if (::agent.isInitialized) agent.disposeForConsent()
                scope.cancel()
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, savedAuth)
                state(AiAccess, "state", false).value = savedAccess
                app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().apply {
                    if (savedLastTeam == null) remove("nuphos.workspace.lastTeamId") else putString("nuphos.workspace.lastTeamId", savedLastTeam)
                }.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
            assertTrue("Unexpected requests: ${unexpected.map { it.method + " " + it.url }}", unexpected.isEmpty())
        }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)
    private fun renderSheet(withInvitation: Boolean = false, dark: Boolean = false) {
        pendingInvitation = withInvitation
        compose.runOnIdle {
            val expected = sourceGeneration
            invitations = InvitationsStore(InvitationsApi(token), WorkspaceApi(token), scope, { sourceGeneration == expected },
                { _, team -> if (team != null) selected = team; true }, { expired++ }, compose.activity.resources)
            setup = WorkspaceSetupStore(WorkspaceApi(token), scope, { sourceGeneration == expected },
                { _, team -> if (team != null) selected = team; true }, { expired++ },
                strings = compose.activity.resources)
            compose.activity.setContent {
                var visible by remember { mutableStateOf(true) }
                NuphosTheme(darkTheme = dark) { if (visible) WorkspaceSetupSheet(setup, invitations) { visible = false } }
            }
        }
        waitText("Team name")
        compose.waitUntil(5_000) { !setup.state.busy && (setup.state.discoveryLoaded || setup.state.discoveryError != null) }
    }
    private fun waitText(text: String, substring: Boolean = false) {
        compose.waitUntil(5_000) { compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun posts() = requests.count { it.method == "POST" }
    private fun create() {
        compose.onNodeWithText("Team name").performScrollTo().performTextInput(" Fixture Alpha ")
        // Not a touch: typing raises the keyboard, and a tap aimed while the sheet is still moving for it lands on the
        // scrim and closes the sheet (#9266). The click action skips the enabled check a touch makes, so assert it.
        compose.onNodeWithText("Create team").performScrollTo().assertIsEnabled().performSemanticsAction(SemanticsActions.OnClick)
    }
    @Test fun actualSheetCreatesOnceAndSelectsSavedRole() {
        release = CountDownLatch(1); renderSheet(); create()
        compose.onNodeWithText("Create team").assertIsNotEnabled()
        compose.waitUntil(5_000) { posts() == 1 }
        assertNull(selected); release!!.countDown()
        waitText("Team selected: Fixture Alpha")
        assertEquals(a, selected); assertEquals(1, posts())
        assertTrue(requests.last { it.url.encodedPath == "/teams" }.method == "GET")
    }
    /** Pictures of the setup sheet with an invitation card, written only when the run has an output directory. */
    @Test fun setupSheetShowsTheInvitationCardInLight() = captureSetupInvitation(false)
    @Test fun setupSheetShowsTheInvitationCardInDark() = captureSetupInvitation(true)

    private fun captureSetupInvitation(dark: Boolean) {
        renderSheet(withInvitation = true, dark = dark)
        waitText("Fixture Gamma")
        compose.onNodeWithText("Accept").assertIsEnabled()
        compose.onNodeWithText("Reject").assertIsEnabled()
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        val name = if (dark) "dark" else "light"
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        java.io.File(dir, "setup-sheet-invitation-$name.png").outputStream().use {
            InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test fun homeAcceptsFromTheBannerAfterCreatingATeam() {
        pendingInvitation = true
        renderHome(emptyList())
        waitText("Set up a team")
        compose.onNodeWithText("Set up a team").performClick()
        waitText("Fixture Gamma")
        create()
        compose.waitUntil(5_000) { agent.selectedTeam == a && compose.onAllNodesWithText("Team name").fetchSemanticsNodes().isEmpty() }
        waitText("Review")
        compose.onNodeWithText("Review").performClick()
        waitText("Accept")
        compose.onNodeWithText("Accept").performScrollTo().performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "POST" && it.url.encodedPath == "/invitations/inv1/accept" } }
        compose.waitUntil(5_000) { agent.selectedTeam == c }
    }

    @Test fun invitationStillAnswersAfterTheSheetCreatesATeam() {
        renderSheet(withInvitation = true); waitText("Fixture Gamma")
        create(); waitText("Team selected: Fixture Alpha")
        compose.onNodeWithText("Accept").performScrollTo().performClick()
        compose.waitUntil(5_000) { requests.any { it.method == "POST" && it.url.encodedPath == "/invitations/inv1/accept" } }
        // The team is selected once the answer arrives, not when the request is sent.
        compose.waitUntil(5_000) { selected == c }
        assertEquals(2, posts())
    }
    @Test fun createAndJoinWaitWhileAnInvitationIsBeingAnswered() {
        release = CountDownLatch(1); renderSheet(withInvitation = true); waitText("Fixture Gamma")
        compose.onNodeWithText("Accept").performScrollTo().performClick()
        compose.waitUntil(5_000) { posts() == 1 }
        compose.onNodeWithText("Join Fixture Beta").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Refresh teams").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Team name").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Create team").performScrollTo().assertIsNotEnabled()
        release!!.countDown()
        compose.waitUntil(5_000) { selected == c }
        compose.onNodeWithText("Join Fixture Beta").performScrollTo().assertIsEnabled()
        assertEquals(1, posts())
    }
    @Test fun invitationsWaitWhileTheSheetIsCreating() {
        release = CountDownLatch(1); renderSheet(withInvitation = true); waitText("Fixture Gamma")
        create(); compose.waitUntil(5_000) { posts() == 1 }
        compose.onNodeWithText("Accept").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Reject").performScrollTo().assertIsNotEnabled()
        release!!.countDown()
        waitText("Team selected: Fixture Alpha")
        compose.onNodeWithText("Accept").performScrollTo().assertIsEnabled()
        assertEquals(1, posts())
    }
    @Test fun actualJoinAndAlreadyMemberBothReadSavedMembership() {
        writeStatus = 409; renderSheet()
        compose.onNodeWithText("Join Fixture Beta").performScrollTo().performClick()
        waitText("Team selected: Fixture Beta")
        assertEquals(b, selected); assertEquals(1, posts())
        assertEquals(false, selected!!.isOwner); assertEquals("EDITOR", selected!!.role)
    }
    @Test fun actualJoin201SelectsOnlySavedTarget() {
        renderSheet(); compose.onNodeWithText("Join Fixture Beta").performScrollTo().performClick()
        waitText("Team selected: Fixture Beta"); assertEquals(b, selected); assertEquals(1, posts())
    }
    @Test fun unknownCreateReconcilesAndNeedsExplicitSavedReview() {
        unknownWrite = true; renderSheet(); create()
        waitText("We could not identify the saved result", true)
        compose.onNodeWithText("Create team").assertIsNotEnabled()
        compose.onNodeWithText("Use Fixture Alpha").performScrollTo().performClick()
        assertEquals(a, selected); assertEquals(1, posts())
        compose.onNodeWithText("Create team").assertIsNotEnabled()
    }
    @Test fun forbiddenDoesNotSignOutAndEmptyDiscoveryIsValid() {
        writeStatus = 403; renderSheet()
        compose.onNodeWithText("Join Fixture Beta").performScrollTo().performClick()
        waitText("You are not allowed to join this team."); assertEquals(0, expired); assertNull(selected)
        discovered = emptyList()
        compose.onNodeWithText("Refresh teams").performScrollTo().performClick()
        waitText("No teams are available to join for this account.")
    }
    @Test fun discoveryForbiddenDoesNotInventJoinOrExpire() {
        discovered = emptyList(); discoveryStatus = 403
        compose.runOnIdle {
            setup = WorkspaceSetupStore(WorkspaceApi(token), scope, { true }, { _, _ -> true }, { expired++ },
                strings = compose.activity.resources)
            compose.activity.setContent { NuphosTheme { WorkspaceSetupSheet(setup) {} } }
        }
        waitText("We could not load teams to join", true)
        compose.onAllNodesWithText("Join Fixture Beta").assertCountEquals(0); assertEquals(0, expired)
    }
    @Test fun dismissedWriteAndLateAccountResultNeverSelect() {
        release = CountDownLatch(1); renderSheet(); create()
        compose.waitUntil(5_000) { posts() == 1 }
        compose.onNodeWithText("Close").performScrollTo().performClick()
        compose.runOnIdle { sourceGeneration += 2 }
        release!!.countDown()
        compose.waitUntil(5_000) { memberships.isNotEmpty() }
        compose.runOnIdle { assertNull(selected); assertTrue(setup.state.reviewRequired) }
        assertEquals(1, posts())
    }
    @Test fun expiredSessionUsesOnlyCurrentSourceHandler() {
        writeStatus = 401; renderSheet()
        compose.onNodeWithText("Join Fixture Beta").performScrollTo().performClick()
        compose.waitUntil(5_000) { expired == 1 }
        assertNull(selected); assertEquals(1, posts())
    }
    @Test fun sameAccountWorkspaceGenerationRejectsLateWrite() {
        release = CountDownLatch(1); renderSheet(); create()
        compose.waitUntil(5_000) { posts() == 1 }
        compose.runOnIdle { sourceGeneration += 2 }
        release!!.countDown()
        compose.waitUntil(5_000) { memberships.isNotEmpty() }
        compose.runOnIdle { setup.close(); assertNull(selected) }
        assertEquals(1, posts())
    }
    private fun chooseWorkspace(team: Team) {
        openTeamSwitcherFromAccount()
        waitText(team.name)
        compose.onAllNodesWithText(team.name).onLast().performClick()
        compose.waitUntil(5_000) { agent.selectedTeam == team }
        compose.waitForIdle()
    }
    private fun renderHome(saved: List<Team>, dark: Boolean = false) {
        memberships = saved
        compose.runOnIdle {
            AiAccess.activate(token); AiAccess.grant(token)
            agent = AgentStore(token, compose.activity); agent.acceptMemberships(saved, saved.firstOrNull()?.id)
            auth = app.authSession
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
            auth.composerDrafts.onIdentity(NuphosUser.preview.id)
            val plans = PlansStore(token)
            val connectors = ConnectorsStore(ConnectorApi(token))
            compose.activity.setContent { NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides agent, LocalAuthSession provides auth,
                    LocalPlansStore provides plans, LocalConnectorsStore provides connectors) {
                    HomeScreen(NuphosUser.preview, rememberNavController())
                }
            } }
        }
    }
    private fun waitTag(tag: String, present: Boolean = true) {
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() == present }
    }
    /** With a team selected, the switcher's Create or join team (in Account) closes Account and opens the setup sheet, as iOS #7238. */
    private fun openCreateOrJoin() {
        openTeamSwitcherFromAccount()
        compose.onNode(hasTestTag("team-create") and hasText("Create or join team")).assertHasClickAction().performClick()
        waitTag("team-switcher", present = false)
        waitTag("account-sheet", present = false)
        waitText("Team name")
    }
    /** As iOS #7238: Home has no team switcher; it is the Account sheet's Switch team row. Opens Account first unless it is up. */
    private fun openTeamSwitcherFromAccount() {
        if (compose.onAllNodesWithTag("account-sheet").fetchSemanticsNodes().isEmpty()) {
            compose.onNodeWithTag("home-account").performClick()
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("account-team-switch").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("account-team-switch").performScrollTo().performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("team-switcher").fetchSemanticsNodes().isNotEmpty() }
    }
    private fun createFromSheet(name: String = " Fixture Alpha ") {
        compose.onNodeWithText("Team name").performScrollTo().performTextInput(name)
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("Create team") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        // The semantic click, as RuntimeSetupFixtureDeviceTest: the keyboard's inset can move the button under a
        // coordinate tap.
        compose.onNodeWithText("Create team").performSemanticsAction(SemanticsActions.OnClick)
    }
    private fun capture(name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        compose.waitForIdle(); Thread.sleep(350)
        java.io.File(dir, "$name.png").outputStream().use {
            InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }
    @Test fun switcherCreateOrJoinCreatesOnceSelectsAndCloses() {
        renderHome(listOf(b))
        compose.waitUntil(5_000) { agent.selectedTeam == b }
        openCreateOrJoin()
        // The setup sheet: Create off until a name is typed, and the teams to join.
        waitText("Join Fixture Beta")
        compose.onNodeWithText("Create team").assertIsNotEnabled()
        createFromSheet()
        compose.waitUntil(5_000) { agent.selectedTeam == a }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Team name").fetchSemanticsNodes().isEmpty() }
        assertEquals(1, posts())
        assertEquals("/teams", requests.single { it.method == "POST" }.url.encodedPath)
    }
    @Test fun switcherCreateOrJoinWithUnknownResultShowsReviewAndConfirmReenablesCreate() = unknownCreateReview(false)
    @Test fun switcherCreateOrJoinWithUnknownResultShowsReviewInDark() = unknownCreateReview(true)

    private fun unknownCreateReview(dark: Boolean) {
        unknownWrite = true
        renderHome(listOf(b), dark)
        compose.waitUntil(5_000) { agent.selectedTeam == b }
        openCreateOrJoin(); createFromSheet()
        // The uncertain write reconciles, then the sheet shows the saved teams instead of a dead Create.
        waitText("We could not identify the saved result", true)
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("I reviewed saved teams") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Create team").assertIsNotEnabled()
        compose.onNodeWithText("Team name").assertIsNotEnabled()
        compose.onNodeWithText("Use Fixture Alpha").assertIsEnabled()
        compose.onNodeWithText("Use Fixture Beta").assertIsEnabled()
        capture("create-or-join-review-${if (dark) "dark" else "light"}")
        compose.onNodeWithText("I reviewed saved teams").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("I reviewed saved teams").fetchSemanticsNodes().isEmpty() }
        // Reviewed: the name field and Create work again, and nothing was posted twice.
        compose.onNodeWithText("Team name").assertIsEnabled()
        compose.onNodeWithText("Create team").assertIsEnabled()
        assertEquals(1, posts())
        compose.runOnIdle { assertEquals(b, agent.selectedTeam) }
    }
    @Test fun switcherCreateOrJoinReviewUsesSavedTeamAndReopensToReview() {
        unknownWrite = true
        renderHome(listOf(b))
        compose.waitUntil(5_000) { agent.selectedTeam == b }
        openCreateOrJoin(); createFromSheet()
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("Use Fixture Alpha") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Use Fixture Alpha").performScrollTo().performClick()
        // Choosing a saved team selects it and closes the sheet.
        compose.waitUntil(5_000) { agent.selectedTeam == a }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Team name").fetchSemanticsNodes().isEmpty() }
        // The account still owes a review: the next Create or join team opens on it, and confirming frees Create.
        openCreateOrJoin()
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("I reviewed saved teams") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Create team").assertIsNotEnabled()
        compose.onNodeWithText("I reviewed saved teams").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("I reviewed saved teams").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Team name").performScrollTo().performTextInput("Fixture Delta")
        compose.onNodeWithText("Create team").assertIsEnabled()
        assertEquals(1, posts())
    }
    @Test fun actualHomeEmptyEntryOpensNativeSetup() {
        renderHome(emptyList())
        waitText("Welcome to Nuphos"); waitText("Create or join a team to get started.")
        compose.onNodeWithTag("home.no-team.action").performClick()
        waitText("Team name"); waitText("Join Fixture Beta")
    }
    @Test fun homeSheetOpensFullyExpandedAndClosesAfterCreate() {
        renderHome(emptyList())
        compose.onNodeWithText("Set up a team").performClick()
        waitText("Join Fixture Beta")
        // Fully expanded, so the last control is on screen without dragging the sheet up.
        compose.onNodeWithText("Close").assertIsDisplayed()
        create()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Team name").fetchSemanticsNodes().isEmpty() }
        compose.runOnIdle { assertEquals(a, agent.selectedTeam) }
        assertEquals(1, posts())
    }
    @Test fun activityRecreationWithFailedReadKeepsUncertainWriteBlocked() {
        release = CountDownLatch(1); renderHome(emptyList())
        compose.runOnIdle {
            NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
        }
        compose.onNodeWithText("Set up a team").performClick()
        waitText("Join Fixture Beta"); create()
        compose.waitUntil(5_000) { posts() == 1 }
        membershipStatus = 500
        compose.activityRule.scenario.recreate()
        release!!.countDown()
        // Create or join team opens the setup sheet on the same review: from the team list's end, or, while the
        // failed read leaves the account without a team, from the Account page's own row (iOS #7238).
        if (compose.onAllNodesWithTag("account-sheet").fetchSemanticsNodes().isEmpty()) compose.onNodeWithTag("home-account").performClick()
        compose.waitUntil(8_000) {
            compose.onAllNodesWithTag("account-team-switch").fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithTag("team-setup").fetchSemanticsNodes().isNotEmpty()
        }
        if (compose.onAllNodesWithTag("team-setup").fetchSemanticsNodes().isNotEmpty()) {
            compose.onNodeWithTag("team-setup").performScrollTo().performClick()
        } else {
            openTeamSwitcherFromAccount()
            compose.onNodeWithTag("team-create").performClick()
        }
        waitText("The request may have completed. Closing this sheet does not undo a saved team.")
        compose.onNodeWithText("Create team").assertIsNotEnabled()
        compose.onNodeWithText("I reviewed saved teams").assertIsNotEnabled()
        assertEquals(1, posts())
    }
    @Test fun revokedSourceClosesSheetWithoutRecompositionLoop() {
        renderHome(emptyList())
        compose.onNodeWithText("Set up a team").performClick()
        waitText("Team name")
        compose.runOnIdle { AiAccess.revoke() }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Team name").fetchSemanticsNodes().isEmpty() }
        compose.waitForIdle()
        assertEquals(0, posts())
    }
    @Test fun invitationRefreshRevealsOnlySavedMembershipInChooser() {
        renderHome(emptyList())
        compose.onNodeWithText("Set up a team").performClick()
        waitText("Join Fixture Beta")
        memberships = listOf(b)
        compose.onNodeWithText("Refresh teams").performScrollTo().performClick()
        compose.waitUntil(5_000) { agent.teams == listOf(b) }
        compose.onNodeWithText("Close").performScrollTo().performClick()
        chooseWorkspace(b)
        assertEquals(0, posts())
    }
    @Test fun actualChooserSwitchesMembershipAndPreservesRealDraftStore() {
        renderHome(listOf(a, b))
        compose.waitUntil(5_000) { agent.selectedTeam == a }
        compose.runOnIdle {
            auth.composerDrafts.bind(NuphosUser.preview.id, a.id, ComposerDrafts.Destination.NewChat)!!.write(" Alpha draft ")
        }
        chooseWorkspace(b)
        compose.runOnIdle {
            assertEquals(b, agent.selectedTeam)
            auth.composerDrafts.bind(NuphosUser.preview.id, b.id, ComposerDrafts.Destination.NewChat)!!.write("Beta draft")
        }
        chooseWorkspace(a)
        compose.runOnIdle {
            assertEquals(a, agent.selectedTeam)
            assertEquals(" Alpha draft ", auth.composerDrafts.bind(NuphosUser.preview.id, a.id, ComposerDrafts.Destination.NewChat)!!.text)
            assertEquals("Beta draft", auth.composerDrafts.bind(NuphosUser.preview.id, b.id, ComposerDrafts.Destination.NewChat)!!.text)
        }
        openTeamSwitcherFromAccount()
        compose.onNodeWithTag("team-create").performClick()
        waitText("Team name")
    }
}
