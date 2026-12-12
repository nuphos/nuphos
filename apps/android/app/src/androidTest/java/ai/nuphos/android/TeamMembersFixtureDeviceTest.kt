package ai.nuphos.android

import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.TeamMembersTransport
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.TeamMembersStore
import ai.nuphos.android.ui.members.TeamMembersPage
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic data only: the members page against an in-memory transport, no network. */
@RunWith(AndroidJUnit4::class)
class TeamMembersFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val owner = TeamMember("owner", name = "Olive Owner", email = "olive@example.com", role = "ADMINISTRATOR")
    private val me = TeamMember("me", name = "Me Myself", email = "me@example.com", role = "ADMINISTRATOR")
    private val editor = TeamMember("ed", name = "Eddie Editor", email = "eddie@example.com", role = "EDITOR")
    private val members = mutableListOf(owner, me, editor)
    private val invitations = mutableListOf(TeamInvitation(id = "inv1", teamId = "t1", inviteeEmail = "new@example.com", role = "VIEWER"))
    private val writes = mutableListOf<String>()

    private val api = object : TeamMembersTransport {
        override suspend fun members() = members.toList()
        override suspend fun invitations() = invitations.toList()
        override suspend fun invite(email: String, role: String): Boolean {
            writes += "invite:$email:$role"
            invitations += TeamInvitation(id = "inv2", teamId = "t1", inviteeEmail = email, role = role); return true
        }
        override suspend fun resend(invitationId: String): Boolean { writes += "resend:$invitationId"; return true }
        override suspend fun cancel(invitationId: String) { writes += "cancel:$invitationId"; invitations.removeAll { it.id == invitationId } }
        override suspend fun setRole(memberId: String, role: String) { writes += "role:$memberId:$role" }
        override suspend fun remove(memberId: String) { writes += "remove:$memberId"; members.removeAll { it.id == memberId } }
        override suspend fun leave() { writes += "leave" }
    }

    private fun render(canManage: Boolean = true, selfId: String = "me") {
        compose.setContent {
            val scope = rememberCoroutineScope()
            val resources = androidx.compose.ui.platform.LocalResources.current
            val store = remember { TeamMembersStore(api, scope, selfId, "owner", canManage, { true }, {}, {}, resources) }
            NuphosTheme { TeamMembersPage(store) }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("member:ed").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun anAdminSeesTheFormAndActionsOnlyForOtherMembers() {
        render()
        compose.onNodeWithTag("members-invite-email").assertIsDisplayed()
        compose.onNodeWithTag("member-menu:ed").assertIsDisplayed()
        compose.onNodeWithTag("member-menu:owner").assertDoesNotExist()
        compose.onNodeWithTag("member-menu:me").assertDoesNotExist()
        compose.onNodeWithTag("invitation:inv1").assertIsDisplayed()
        compose.onNodeWithTag("members-leave").assertIsDisplayed()
    }

    @Test fun removingAMemberAsksFirstThenCallsTheServer() {
        render()
        compose.onNodeWithTag("member-menu:ed").performClick()
        compose.onNodeWithText("Remove from team").performClick()
        compose.onNodeWithText("Remove Eddie Editor from the team? They lose access right away.").assertIsDisplayed()
        compose.onNodeWithText("Remove from team").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("member:ed").fetchSemanticsNodes().isEmpty() }
        assertEquals(listOf("remove:ed"), writes)
    }

    @Test fun invitingSendsTheEmailAndRole() {
        render()
        compose.onNodeWithTag("members-invite-email").performTextInput("fresh@example.com")
        compose.onNodeWithTag("members-invite-send").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv2").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(listOf("invite:fresh@example.com:EDITOR"), writes)
    }

    @Test fun aPlainMemberCanOnlyLeave() {
        render(canManage = false, selfId = "ed")
        compose.onNodeWithTag("members-invite-email").assertDoesNotExist()
        compose.onNodeWithTag("member-menu:me").assertDoesNotExist()
        compose.onNodeWithTag("members-leave").assertIsDisplayed()
    }

    @Test fun theOwnerHasNoLeaveButton() {
        render(selfId = "owner")
        compose.onNodeWithTag("members-leave").assertDoesNotExist()
    }
}
