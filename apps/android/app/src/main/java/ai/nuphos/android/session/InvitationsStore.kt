package ai.nuphos.android.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.R
import ai.nuphos.android.data.InvitationsTransport
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.WorkspaceTransport
import ai.nuphos.android.data.serverCode
import ai.nuphos.android.data.serverStatus
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

data class InvitationsState(
    val invitations: List<TeamInvitation> = emptyList(),
    /** The POST succeeded. Only the membership read may be retried. */
    val joining: TeamInvitation? = null,
    val loaded: Boolean = false,
    /** The invitation being answered, so its buttons wait and no second answer goes out. */
    val busyId: String? = null,
    val refreshing: Boolean = false,
    val error: String? = null,
    /** The invitation [error] belongs to, so its card shows the message and a Retry; null when it is the list's. */
    val errorId: String? = null,
)

/**
 * The invitations this account has not answered. Accepting reads the teams back and selects the
 * one joined, so the person lands in it; [applyMemberships] is false when that read is stale.
 */
class InvitationsStore(
    private val api: InvitationsTransport,
    private val workspace: WorkspaceTransport,
    private val scope: CoroutineScope,
    private val sourceCurrent: () -> Boolean,
    private val applyMemberships: (List<Team>, Team?) -> Boolean,
    private val expired: () -> Unit,
    /** Messages for the sheet; absent in JVM tests, where they read as empty. */
    private val strings: android.content.res.Resources? = null,
) {
    var state by mutableStateOf(InvitationsState())
        private set
    private var generation = 0L
    private var job: Job? = null
    private var failedAccept = true
    private fun text(id: Int, vararg args: Any): String = strings?.getString(id, *args).orEmpty()
    private fun current(ticket: Long) = generation == ticket && sourceCurrent()

    val pendingCount: Int get() = state.invitations.size

    fun refresh() {
        if (state.busyId != null || state.refreshing || !sourceCurrent()) return
        val ticket = ++generation
        state = state.copy(refreshing = true, error = null, errorId = null)
        job = scope.launch {
            try {
                state.joining?.let {
                    join(ticket, it.teamId)
                    return@launch
                }
                val pending = api.pending()
                if (current(ticket)) state = state.copy(invitations = pending, loaded = true)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (current(ticket)) fail(e)
            } finally {
                if (current(ticket)) state = state.copy(refreshing = false)
            }
        }
    }

    fun accept(invitation: TeamInvitation) = answer(invitation, accept = true)

    fun reject(invitation: TeamInvitation) = answer(invitation, accept = false)

    /** Sends the answer that failed again; for a failed list read, reads the list again. */
    fun retry(invitation: TeamInvitation?) {
        if (invitation == null) refresh() else answer(invitation, failedAccept)
    }

    fun close() {
        generation++
        job?.cancel(); job = null
        state = state.copy(busyId = null, refreshing = false)
    }

    private fun answer(invitation: TeamInvitation, accept: Boolean) {
        if (state.busyId != null || state.joining != null || !sourceCurrent()) return
        val ticket = ++generation
        failedAccept = accept
        state = state.copy(busyId = invitation.id, refreshing = false, error = null, errorId = null)
        job = scope.launch {
            try {
                // An invitation that is already gone was answered elsewhere; either way it is off the list.
                try {
                    if (accept) api.accept(invitation.id) else api.reject(invitation.id)
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    if (e.serverCode() != "invitation_not_found") throw e
                    if (current(ticket)) state = state.copy(error = text(R.string.invitations_gone))
                }
                if (!current(ticket)) return@launch
                state = state.copy(
                    invitations = state.invitations.filterNot { it.id == invitation.id },
                    joining = invitation.takeIf { accept && state.error == null },
                )
                if (accept) join(ticket, invitation.teamId)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (current(ticket)) fail(e, invitation.id)
            } finally {
                if (current(ticket)) state = state.copy(busyId = null)
            }
        }
    }

    /** The accept is final once it is answered, so a failed read back only means the team is not selected yet. */
    private suspend fun join(ticket: Long, teamId: String) {
        val saved = workspace.memberships()
        if (!current(ticket)) return
        val team = saved.firstOrNull { it.id == teamId }
        if (team == null && state.joining != null) {
            state = state.copy(error = text(R.string.couldnt_load_teams))
            return
        }
        if (applyMemberships(saved, team)) state = state.copy(joining = null)
    }

    private fun fail(e: Exception, invitationId: String? = null) {
        if (e is NuphosApi.Failure.Unauthorized) expired()
        else if (state.joining != null) state = state.copy(error = text(R.string.couldnt_load_teams))
        else state = state.copy(error = errorText(e), errorId = invitationId)
    }

    private fun errorText(e: Exception): String = when {
        e.serverCode() == "team_not_found" -> text(R.string.invitations_team_gone)
        e.serverStatus() == 403 -> text(R.string.invitations_forbidden)
        else -> text(R.string.invitations_failed)
    }
}
