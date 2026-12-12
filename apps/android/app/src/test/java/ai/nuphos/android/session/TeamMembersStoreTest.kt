package ai.nuphos.android.session

import ai.nuphos.android.data.*
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamMember
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class TeamMembersStoreTest {
    private val owner = TeamMember("owner", name = "Olive", role = "ADMINISTRATOR")
    private val me = TeamMember("me", name = "Me", role = "ADMINISTRATOR")
    private val editor = TeamMember("ed", name = "Eddie", role = "EDITOR")
    private val sent = TeamInvitation(id = "inv1", teamId = "t1", inviteeEmail = "new@example.com", role = "VIEWER")

    private class Fake(var members: List<TeamMember>, var invitations: List<TeamInvitation> = emptyList()) : TeamMembersTransport {
        val writes = mutableListOf<String>()
        var error: Exception? = null
        var emailSent = true
        var wait: CompletableDeferred<Unit>? = null
        private suspend fun write(what: String) { writes += what; wait?.await(); error?.let { throw it } }
        override suspend fun members() = members
        override suspend fun invitations() = invitations
        override suspend fun invite(email: String, role: String): Boolean { write("invite:$email:$role"); return emailSent }
        override suspend fun resend(invitationId: String): Boolean { write("resend:$invitationId"); return emailSent }
        override suspend fun cancel(invitationId: String) = write("cancel:$invitationId")
        override suspend fun setRole(memberId: String, role: String) = write("role:$memberId:$role")
        override suspend fun remove(memberId: String) = write("remove:$memberId")
        override suspend fun leave() = write("leave")
    }

    private fun refusal(code: String?, status: Int) = AgentChatApi.Conflict.Other(code, "server said no", status)

    private fun store(
        scope: kotlinx.coroutines.CoroutineScope, api: TeamMembersTransport, canManage: Boolean = true,
        selfId: String = "me", ownerId: String? = "owner", expired: () -> Unit = {}, onLeft: suspend () -> Unit = {},
        current: () -> Boolean = { true }, leaveScope: kotlinx.coroutines.CoroutineScope = scope,
    ) = TeamMembersStore(api, scope, selfId, ownerId, canManage, current, expired, onLeft, leaveScope = leaveScope)

    @Test fun refreshLoadsMembersAndInvitations() = runTest {
        val s = store(this, Fake(listOf(owner, me, editor), listOf(sent)))
        s.refresh(); advanceUntilIdle()
        assertEquals(3, s.state.members.size); assertEquals(1, s.state.invitations.size); assertTrue(s.state.loaded)
    }

    @Test fun anAdminCanChangeAnyoneButThemselvesAndTheOwner() = runTest {
        val s = store(this, Fake(emptyList()))
        assertFalse(s.canChange(me)); assertFalse(s.canChange(owner)); assertTrue(s.canChange(editor))
        assertFalse(store(this, Fake(emptyList()), canManage = false).canChange(editor))
    }

    @Test fun theOwnerCannotLeaveButEveryoneElseCan() = runTest {
        assertFalse(store(this, Fake(emptyList()), selfId = "owner").canLeave)
        assertTrue(store(this, Fake(emptyList())).canLeave)
    }

    @Test fun inviteRejectsABadAddressWithoutCallingTheServer() = runTest {
        val api = Fake(listOf(me)); val s = store(this, api)
        s.invite("not-an-email", "EDITOR"); advanceUntilIdle()
        assertTrue(api.writes.isEmpty())
    }

    @Test fun inviteSendsTrimmedAddressThenReloadsAndClearsTheForm() = runTest {
        val api = Fake(listOf(me)); var cleared = false
        val s = store(this, api)
        s.invite("  new@example.com ", "VIEWER") { cleared = true }; advanceUntilIdle()
        assertEquals(listOf("invite:new@example.com:VIEWER"), api.writes)
        assertTrue(cleared); assertNull(s.state.busy); assertTrue(s.state.loaded)
    }

    @Test fun aMemberWithoutManageRightsCannotWrite() = runTest {
        val api = Fake(listOf(me, editor)); val s = store(this, api, canManage = false)
        s.invite("a@b.dev", "EDITOR"); s.resend(sent); s.cancel(sent); s.setRole(editor, "VIEWER", "Viewer"); s.remove(editor); advanceUntilIdle()
        assertTrue(api.writes.isEmpty())
    }

    @Test fun setRoleAndRemoveSkipTheOwnerAndSelf() = runTest {
        val api = Fake(listOf(owner, me, editor)); val s = store(this, api)
        s.setRole(owner, "VIEWER", "Viewer"); s.remove(owner); s.setRole(me, "VIEWER", "Viewer"); s.remove(me); advanceUntilIdle()
        assertTrue(api.writes.isEmpty())
        s.setRole(editor, "VIEWER", "Viewer"); advanceUntilIdle()
        s.remove(editor); advanceUntilIdle()
        assertEquals(listOf("role:ed:VIEWER", "remove:ed"), api.writes)
    }

    @Test fun oneWriteRunsAtATime() = runTest {
        val api = Fake(listOf(me, editor)); api.wait = CompletableDeferred()
        val s = store(this, api)
        s.remove(editor); s.setRole(editor, "VIEWER", "Viewer"); s.invite("a@b.dev", "EDITOR"); runCurrent()
        assertEquals(listOf("remove:ed"), api.writes); assertEquals("ed", s.state.busy)
        api.wait!!.complete(Unit); advanceUntilIdle()
        assertNull(s.state.busy)
    }

    @Test fun aRefusalKeepsTheListsFreshAndReportsNothingAsDone() = runTest {
        val api = Fake(listOf(me, editor)); api.error = refusal("member_not_found", 404)
        val s = store(this, api)
        s.remove(editor); advanceUntilIdle()
        assertNull(s.state.busy); assertNull(s.state.notice); assertTrue(s.state.loaded)
    }

    @Test fun cancelAndResendReachTheServer() = runTest {
        val api = Fake(listOf(me), listOf(sent)); val s = store(this, api)
        s.resend(sent); advanceUntilIdle(); s.cancel(sent); advanceUntilIdle()
        assertEquals(listOf("resend:inv1", "cancel:inv1"), api.writes)
    }

    @Test fun leaveCallsBackOnceTheServerAgrees() = runTest {
        val api = Fake(listOf(me)); var left = 0
        val s = store(this, api, onLeft = { left++ })
        s.leave(); advanceUntilIdle()
        assertEquals(listOf("leave"), api.writes); assertEquals(1, left)
    }

    @Test fun theOwnerLeavingDoesNothing() = runTest {
        val api = Fake(listOf(owner)); var left = 0
        val s = store(this, api, selfId = "owner", onLeft = { left++ })
        s.leave(); advanceUntilIdle()
        assertTrue(api.writes.isEmpty()); assertEquals(0, left)
    }

    @Test fun closingThePageDuringALeaveStillCallsBack() = runTest {
        val api = Fake(listOf(me)); api.wait = CompletableDeferred(); var left = 0
        val page = kotlinx.coroutines.Job(coroutineContext[kotlinx.coroutines.Job])
        val s = store(kotlinx.coroutines.CoroutineScope(coroutineContext + page), api, onLeft = { left++ }, leaveScope = this)
        s.leave(); runCurrent()
        s.close(); page.cancel(); api.wait!!.complete(Unit); advanceUntilIdle()
        assertEquals(listOf("leave"), api.writes); assertEquals(1, left)
    }

    @Test fun aRefusedLeaveDoesNotCallBack() = runTest {
        val api = Fake(listOf(me)); api.error = refusal("cannot_leave_as_last_admin", 409); var left = 0
        val s = store(this, api, onLeft = { left++ })
        s.leave(); advanceUntilIdle()
        assertEquals(0, left); assertNull(s.state.busy)
    }

    @Test fun unauthorizedExpiresTheSession() = runTest {
        val api = Fake(listOf(me, editor)); api.error = NuphosApi.Failure.Unauthorized
        var expired = 0
        val s = store(this, api, expired = { expired++ })
        s.remove(editor); advanceUntilIdle()
        assertEquals(1, expired)
    }

    @Test fun aStaleSourceDropsTheAnswer() = runTest {
        var fresh = true
        val api = Fake(listOf(me, editor)); api.wait = CompletableDeferred()
        val s = store(this, api, current = { fresh })
        s.remove(editor); runCurrent()
        fresh = false; api.wait!!.complete(Unit); advanceUntilIdle()
        assertNull(s.state.notice); assertFalse(s.state.loaded)
    }

    @Test fun closeStopsWorkInFlight() = runTest {
        val api = Fake(listOf(me, editor)); api.wait = CompletableDeferred()
        val s = store(this, api)
        s.remove(editor); runCurrent(); s.close(); api.wait!!.complete(Unit); advanceUntilIdle()
        assertNull(s.state.busy); assertFalse(s.state.loaded)
    }
}
