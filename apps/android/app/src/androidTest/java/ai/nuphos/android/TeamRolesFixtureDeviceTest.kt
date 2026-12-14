package ai.nuphos.android

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.InvitationsTransport
import ai.nuphos.android.data.TeamMembersTransport
import ai.nuphos.android.data.WorkspaceTransport
import ai.nuphos.android.model.InvitationTeam
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.session.TeamMembersStore
import ai.nuphos.android.ui.invitations.InvitationRows
import ai.nuphos.android.ui.members.TeamMembersPage
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * What each team role can and can't do, on the members page and on a received invitation (#6839). Synthetic
 * data against in-memory transports; Light and Dark pictures are written when the run hands over an output directory.
 */
@RunWith(AndroidJUnit4::class)
class TeamRolesFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private var dark by mutableStateOf(false)
    private val members = listOf(
        TeamMember("owner", name = "Olive Owner", email = "olive@example.com", role = "ADMINISTRATOR"),
        TeamMember("me", name = "Me Myself", email = "me@example.com", role = "ADMINISTRATOR"),
        TeamMember("ed", name = "Eddie Editor", email = "eddie@example.com", role = "EDITOR"),
    )
    private val writes = mutableListOf<String>()

    private val api = object : TeamMembersTransport {
        override suspend fun members() = members
        override suspend fun invitations() = emptyList<TeamInvitation>()
        override suspend fun invite(email: String, role: String): Boolean { writes += "invite:$email:$role"; return true }
        override suspend fun resend(invitationId: String) = true
        override suspend fun cancel(invitationId: String) {}
        override suspend fun setRole(memberId: String, role: String) { writes += "role:$memberId:$role" }
        override suspend fun remove(memberId: String) {}
        override suspend fun leave() {}
    }

    private fun renderMembers() {
        compose.setContent {
            val scope = rememberCoroutineScope()
            val resources = androidx.compose.ui.platform.LocalResources.current
            val store = remember { TeamMembersStore(api, scope, "me", "owner", true, { true }, {}, {}, resources) }
            NuphosTheme(darkTheme = dark) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { TeamMembersPage(store) }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("member:ed").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun renderInvitation(role: String) {
        val invitation = TeamInvitation(id = "inv1", teamId = "507f1f77bcf86cd799439011",
            team = InvitationTeam("507f1f77bcf86cd799439011", "Fixture Alpha"), inviteeEmail = "me@example.com", role = role)
        val invitations = object : InvitationsTransport {
            override suspend fun pending() = listOf(invitation)
            override suspend fun accept(id: String) {}
            override suspend fun reject(id: String) {}
        }
        val teams = object : WorkspaceTransport {
            override suspend fun memberships() = emptyList<Team>()
            override suspend fun discoverable() = emptyList<Team>()
            override suspend fun create(name: String) = throw UnsupportedOperationException()
            override suspend fun join(teamId: String) = throw UnsupportedOperationException()
        }
        compose.setContent {
            val scope = rememberCoroutineScope()
            val resources = androidx.compose.ui.platform.LocalResources.current
            val store = remember { InvitationsStore(invitations, teams, scope, { true }, { _, _ -> true }, {}, resources) }
            androidx.compose.runtime.LaunchedEffect(store) { store.refresh() }
            NuphosTheme(darkTheme = dark) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { InvitationRows(store) }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv1").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun shoot(name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.waitForIdleSync()
        Thread.sleep(400)
        val image = instrumentation.uiAutomation.takeScreenshot() ?: error("No screenshot")
        File(dir, "$name.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }

    private fun bothThemes(name: String) {
        dark = false; shoot("$name-light")
        dark = true; shoot("$name-dark")
        dark = false
    }

    private fun shows(text: String) = compose.onNodeWithText(text).assertIsDisplayed()
    /** A row of the can / can't list, which may sit below the fold. */
    private fun listed(text: String) = compose.onNodeWithText(text).assertExists()

    @Test fun theInviteFormListsWhatTheChosenRoleCanAndCannotDo() {
        renderMembers()
        // The form shows the chosen role in one line, so the members stay in view until it is opened.
        shows("Edits the team’s shared work and uses its credentials, but can’t connect integrations or manage members.")
        compose.onNodeWithTag("role-capabilities").assertDoesNotExist()
        compose.onNodeWithTag("member-menu:ed").assertIsDisplayed()
        bothThemes("team-roles-invite-collapsed")
        compose.onNodeWithTag("role-summary").performClick()
        // An invite starts as Editor: credentials yes, members no.
        compose.onNodeWithTag("can:use-credentials").assertExists()
        compose.onNodeWithTag("cannot:manage-members").assertExists()
        listed("Use the team’s cloud, Kubernetes and Git credentials")
        listed("Invite people, change roles and remove members")
        bothThemes("team-roles-invite-editor")

        compose.onNodeWithTag("members-invite-role").performClick()
        shows("Sees the team’s work, chats with Bots and runs read-only database queries, but can’t edit shared work or use cloud, Kubernetes or Git credentials.")
        shows("Everything an Editor can do, plus members, integrations and team settings.")
        bothThemes("team-roles-invite-menu")
        compose.onNodeWithTag("invite-role:VIEWER").performClick()
        compose.onNodeWithTag("cannot:use-credentials").assertExists()
        compose.onNodeWithTag("can:use-credentials").assertDoesNotExist()
        compose.onNodeWithTag("can:chat").assertExists()
        compose.onNodeWithTag("can:query-databases").assertExists()

        compose.onNodeWithTag("members-invite-role").performClick()
        compose.onNodeWithTag("invite-role:ADMINISTRATOR").performClick()
        shows("Role: Administrator")
        compose.onNodeWithTag("can:manage-team-settings").assertExists()
        assertEquals(0, compose.onAllNodes(hasTestTagPrefix("cannot:")).fetchSemanticsNodes().size)

        compose.onNodeWithTag("members-invite-email").performTextInput("fresh@example.com")
        compose.onNodeWithTag("members-invite-send").performClick()
        compose.waitUntil(5_000) { writes.isNotEmpty() }
        assertEquals(listOf("invite:fresh@example.com:ADMINISTRATOR"), writes)
    }

    @Test fun theRoleMenuExplainsEachRoleAndAsksBeforeChangingIt() {
        renderMembers()
        compose.onNodeWithTag("member-menu:ed").performScrollTo().performClick()
        shows("Sees the team’s work, chats with Bots and runs read-only database queries, but can’t edit shared work or use cloud, Kubernetes or Git credentials.")
        bothThemes("team-roles-member-menu")
        compose.onNodeWithTag("member-role:ed:VIEWER").performClick()
        // Nothing is written until the change is confirmed.
        shows("Change Eddie Editor to Viewer? Sees the team’s work, chats with Bots and runs read-only database queries, but can’t edit shared work or use cloud, Kubernetes or Git credentials.")
        assertEquals(emptyList<String>(), writes)
        bothThemes("team-roles-confirm")
        compose.onNodeWithTag("confirm-action").performClick()
        compose.waitUntil(5_000) { writes.isNotEmpty() }
        assertEquals(listOf("role:ed:VIEWER"), writes)
    }

    @Test fun cancellingTheRoleChangeWritesNothing() {
        renderMembers()
        compose.onNodeWithTag("member-menu:ed").performScrollTo().performClick()
        compose.onNodeWithTag("member-role:ed:ADMINISTRATOR").performClick()
        shows("Change Eddie Editor to Administrator? Everything an Editor can do, plus members, integrations and team settings.")
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertEquals(emptyList<String>(), writes)
    }

    @Test fun administratorIsSpelledOutLikeOnDesktopAndIos() {
        renderMembers()
        compose.onNodeWithTag("member:me").assert(hasAnyDescendant(hasText("Administrator", substring = false)))
        assertEquals(0, compose.onAllNodesWithText("Admin").fetchSemanticsNodes().size)
    }

    @Test fun aReceivedInvitationOpensOntoWhatTheRoleCanDo() {
        renderInvitation("VIEWER")
        shows("Sees the team’s work, chats with Bots and runs read-only database queries, but can’t edit shared work or use cloud, Kubernetes or Git credentials.")
        compose.onNodeWithTag("role-capabilities").assertDoesNotExist()
        bothThemes("team-roles-invitation-collapsed")
        compose.onNodeWithTag("role-summary").performClick()
        compose.onNodeWithTag("can:view-team").assertExists()
        compose.onNodeWithTag("can:query-databases").assertExists()
        compose.onNodeWithTag("cannot:use-credentials").assertExists()
        listed("Use the team’s cloud, Kubernetes and Git credentials")
        bothThemes("team-roles-invitation-viewer")
    }

    @Test fun anInvitationToARoleTheAppDoesNotKnowClaimsNothing() {
        // A role newer than the app: no other role's summary, and no list it would reach none of. iOS does the same.
        renderInvitation("BILLING")
        compose.onNodeWithTag("invitation:inv1").assertIsDisplayed()
        compose.onNodeWithTag("role-summary").assertDoesNotExist()
        compose.onNodeWithTag("role-capabilities").assertDoesNotExist()
        assertEquals(0, compose.onAllNodesWithText("Edits the team’s shared work", substring = true).fetchSemanticsNodes().size)
    }

    private fun hasTestTagPrefix(prefix: String) = SemanticsMatcher("testTag starts with $prefix") { node ->
        node.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true
    }
}
