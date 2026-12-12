package ai.nuphos.android.session

import ai.nuphos.android.data.*
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class InvitationsStoreTest {
    private val invitation = TeamInvitation(id = "inv1", teamId = "507f1f77bcf86cd799439011", inviteeEmail = "me@example.com")
    private val other = TeamInvitation(id = "inv2", teamId = "507f1f77bcf86cd799439012", inviteeEmail = "me@example.com")
    private val joined = Team("507f1f77bcf86cd799439011", "Joined", role = "EDITOR", isOwner = false)

    private class Invites(var pending: List<TeamInvitation>) : InvitationsTransport {
        val answered = mutableListOf<String>()
        var error: Exception? = null
        var wait: CompletableDeferred<Unit>? = null
        override suspend fun pending() = pending
        override suspend fun accept(id: String) { answered += "accept:$id"; wait?.await(); error?.let { throw it } }
        override suspend fun reject(id: String) { answered += "reject:$id"; wait?.await(); error?.let { throw it } }
    }

    private class Teams(var saved: List<Team>) : WorkspaceTransport {
        var reads = 0
        var readError: Exception? = null
        override suspend fun memberships(): List<Team> { reads++; readError?.let { throw it }; return saved }
        override suspend fun discoverable() = emptyList<Team>()
        override suspend fun create(name: String) = throw UnsupportedOperationException()
        override suspend fun join(teamId: String) = throw UnsupportedOperationException()
    }

    private fun other(code: String?, status: Int) = AgentChatApi.Conflict.Other(code, "server said no", status)

    @Test fun refreshListsPendingInvitations() = runTest {
        val store = InvitationsStore(Invites(listOf(invitation, other)), Teams(emptyList()), this, { true }, { _, _ -> true }, {})
        store.refresh(); advanceUntilIdle()
        assertEquals(2, store.pendingCount); assertTrue(store.state.loaded)
    }

    @Test fun acceptReadsTeamsBackAndSelectsTheTeamJoined() = runTest {
        val invites = Invites(listOf(invitation, other))
        var selected: Team? = null
        val store = InvitationsStore(invites, Teams(listOf(joined)), this, { true }, { _, team -> selected = team; true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); advanceUntilIdle()
        assertEquals(listOf("accept:inv1"), invites.answered)
        assertEquals(joined, selected)
        assertEquals(listOf(other), store.state.invitations)
        assertNull(store.state.busyId)
    }

    @Test fun retryAfterAcceptOnlyReadsMemberships() = runTest {
        val invites = Invites(listOf(invitation))
        val teams = Teams(listOf(joined)).apply { readError = IOException("offline") }
        var selected: Team? = null
        val store = InvitationsStore(invites, teams, this, { true }, { _, team -> selected = team; true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); advanceUntilIdle()
        assertEquals(0, store.pendingCount)
        assertNotNull(store.state.error)
        teams.readError = null
        store.retry(null); advanceUntilIdle()
        assertEquals(joined, selected)
        assertNull(store.state.error)
        assertEquals(2, teams.reads)
        assertEquals(listOf("accept:inv1"), invites.answered)
    }

    @Test fun rejectOnlyDropsTheInvitation() = runTest {
        val invites = Invites(listOf(invitation))
        val teams = Teams(emptyList())
        val store = InvitationsStore(invites, teams, this, { true }, { _, _ -> true }, {})
        store.refresh(); advanceUntilIdle()
        store.reject(invitation); advanceUntilIdle()
        assertEquals(listOf("reject:inv1"), invites.answered)
        assertEquals(0, store.pendingCount); assertEquals(0, teams.reads)
    }

    @Test fun secondAnswerWaitsWhileOneIsInFlight() = runTest {
        val invites = Invites(listOf(invitation, other)); invites.wait = CompletableDeferred()
        val store = InvitationsStore(invites, Teams(listOf(joined)), this, { true }, { _, _ -> true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); store.accept(other); store.reject(other); runCurrent()
        assertEquals(listOf("accept:inv1"), invites.answered); assertEquals("inv1", store.state.busyId)
        invites.wait!!.complete(Unit); advanceUntilIdle()
        assertNull(store.state.busyId)
    }

    @Test fun invitationAlreadyGoneLeavesTheListWithoutFailing() = runTest {
        val invites = Invites(listOf(invitation)); invites.error = other("invitation_not_found", 404)
        val store = InvitationsStore(invites, Teams(emptyList()), this, { true }, { _, _ -> true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); advanceUntilIdle()
        assertEquals(0, store.pendingCount)
    }

    @Test fun failedAnswerKeepsTheInvitationForARetry() = runTest {
        val invites = Invites(listOf(invitation)); invites.error = IOException("offline")
        var applied = false
        val store = InvitationsStore(invites, Teams(listOf(joined)), this, { true }, { _, _ -> applied = true; true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); advanceUntilIdle()
        assertEquals(1, store.pendingCount); assertFalse(applied); assertNull(store.state.busyId)
        invites.error = null
        store.accept(invitation); advanceUntilIdle()
        assertTrue(applied); assertEquals(0, store.pendingCount)
    }

    @Test fun expiredSessionSignsOutInsteadOfShowingAnError() = runTest {
        val invites = Invites(listOf(invitation)); invites.error = NuphosApi.Failure.Unauthorized
        var expired = 0
        val store = InvitationsStore(invites, Teams(emptyList()), this, { true }, { _, _ -> true }, { expired++ })
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); advanceUntilIdle()
        assertEquals(1, expired); assertNull(store.state.error)
    }

    @Test fun staleSourceDropsTheTeamsRead() = runTest {
        val invites = Invites(listOf(invitation)); invites.wait = CompletableDeferred()
        var generation = 1; var applies = 0
        val store = InvitationsStore(invites, Teams(listOf(joined)), this, { generation == 1 }, { _, _ -> applies++; true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); runCurrent(); generation = 2
        invites.wait!!.complete(Unit); advanceUntilIdle()
        assertEquals(0, applies)
    }

    @Test fun closeCancelsWhatIsInFlight() = runTest {
        val invites = Invites(listOf(invitation)); invites.wait = CompletableDeferred()
        var applies = 0
        val store = InvitationsStore(invites, Teams(listOf(joined)), this, { true }, { _, _ -> applies++; true }, {})
        store.refresh(); advanceUntilIdle()
        store.accept(invitation); runCurrent(); store.close()
        invites.wait!!.complete(Unit); advanceUntilIdle()
        assertEquals(0, applies); assertNull(store.state.busyId)
    }

    @Test fun failedAnswerPutsTheErrorOnItsOwnInvitation() = runTest {
        val invites = Invites(listOf(invitation, other)); invites.error = IOException("offline")
        val store = InvitationsStore(invites, Teams(listOf(joined)), this, { true }, { _, _ -> true }, {})
        store.refresh(); advanceUntilIdle()
        store.reject(other); advanceUntilIdle()
        assertEquals("inv2", store.state.errorId); assertNotNull(store.state.error)
        store.reject(invitation)
        assertNull(store.state.error); assertNull(store.state.errorId)
    }

    @Test fun retrySendsTheAnswerThatFailedAgain() = runTest {
        val invites = Invites(listOf(invitation)); invites.error = IOException("offline")
        val teams = Teams(listOf(joined))
        val store = InvitationsStore(invites, teams, this, { true }, { _, _ -> true }, {})
        store.refresh(); advanceUntilIdle()
        store.reject(invitation); advanceUntilIdle()
        invites.error = null
        store.retry(invitation); advanceUntilIdle()
        assertEquals(listOf("reject:inv1", "reject:inv1"), invites.answered)
        assertEquals(0, store.pendingCount); assertEquals(0, teams.reads)
    }

    @Test fun retryWithoutAnInvitationReadsTheListAgain() = runTest {
        val invites = Invites(listOf(invitation))
        val store = InvitationsStore(invites, Teams(emptyList()), this, { true }, { _, _ -> true }, {})
        store.retry(null); advanceUntilIdle()
        assertTrue(store.state.loaded); assertEquals(1, store.pendingCount)
    }
}
