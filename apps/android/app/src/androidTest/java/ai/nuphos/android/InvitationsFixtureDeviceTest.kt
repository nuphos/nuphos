package ai.nuphos.android

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.InvitationsTransport
import ai.nuphos.android.data.WorkspaceTransport
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.InvitationTeam
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.ui.invitations.InvitationRows
import ai.nuphos.android.ui.invitations.InvitationsBanner
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic data only: the invitation rows and banner against in-memory transports, no network. */
@RunWith(AndroidJUnit4::class)
class InvitationsFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val joined = Team("507f1f77bcf86cd799439011", "Fixture Alpha", role = "EDITOR", isOwner = false)
    private val invites = mutableListOf(
        TeamInvitation(id = "inv1", teamId = joined.id, team = InvitationTeam(joined.id, "Fixture Alpha"), inviteeEmail = "me@example.com", role = "EDITOR",
            invitedAt = java.time.Instant.now().minus(java.time.Duration.ofDays(2)).toString()),
        TeamInvitation(id = "inv2", teamId = "507f1f77bcf86cd799439012", team = InvitationTeam("507f1f77bcf86cd799439012", "Fixture Beta"), inviteeEmail = "me@example.com", role = "VIEWER"),
    )
    private val answered = mutableListOf<String>()
    private var failNext = false
    private var selected: Team? = null

    private val api = object : InvitationsTransport {
        override suspend fun pending() = invites.toList()
        override suspend fun accept(id: String) { answered += "accept:$id"; invites.removeAll { it.id == id } }
        override suspend fun reject(id: String) {
            if (failNext) { failNext = false; throw java.io.IOException("offline") }
            answered += "reject:$id"; invites.removeAll { it.id == id }
        }
    }
    private val teams = object : WorkspaceTransport {
        override suspend fun memberships() = listOf(joined)
        override suspend fun discoverable() = emptyList<Team>()
        override suspend fun create(name: String) = throw UnsupportedOperationException()
        override suspend fun join(teamId: String) = throw UnsupportedOperationException()
    }

    private fun render() {
        compose.setContent {
            val scope = rememberCoroutineScope()
            val resources = androidx.compose.ui.platform.LocalResources.current
            val store = remember { InvitationsStore(api, teams, scope, { true }, { _, team -> selected = team; true }, {}, resources) }
            androidx.compose.runtime.LaunchedEffect(store) { store.refresh() }
            NuphosTheme { Column { InvitationsBanner(store) {}; InvitationRows(store) } }
        }
    }

    @Test fun acceptingJoinsTheTeamAndDropsTheRow() {
        render()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv1").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("invitations-banner").assertIsDisplayed()
        compose.onNodeWithTag("invitation:inv1").assertIsDisplayed()
        compose.onNodeWithTag("invitation:inv2").assertIsDisplayed()
        compose.onAllNodesWithText("Accept")[0].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv1").fetchSemanticsNodes().isEmpty() }
        assertEquals(listOf("accept:inv1"), answered)
        assertEquals(joined, selected)
        compose.onNodeWithTag("invitation:inv2").assertIsDisplayed()
    }

    @Test fun rejectingOnlyDropsTheRow() {
        render()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv2").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("Reject")[1].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv2").fetchSemanticsNodes().isEmpty() }
        assertEquals(listOf("reject:inv2"), answered)
        compose.onNodeWithTag("invitation:inv1").assertIsDisplayed()
    }

    @Test fun theBannerIsGoneWhenNothingIsPending() {
        invites.clear()
        render()
        compose.waitForIdle()
        compose.onNodeWithTag("invitations-banner").assertDoesNotExist()
        compose.onNodeWithTag("invitations-empty").assertIsDisplayed()
    }

    @Test fun eachCardNamesTheRoleAndHowLongAgoItWasSent() {
        render()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv1").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Editor · ", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Viewer").assertIsDisplayed()
        compose.onNodeWithText("2 team invitations").assertIsDisplayed()
    }

    @Test fun aFailedAnswerShowsItsErrorOnThatCardAndRetryAnswersAgain() {
        failNext = true
        render()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv2").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("Reject")[1].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation-error:inv2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("invitation-error:inv1").assertDoesNotExist()
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv2").fetchSemanticsNodes().isEmpty() }
        assertEquals(listOf("reject:inv2"), answered)
    }
}
