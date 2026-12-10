package ai.nuphos.android.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TeamMembersTransport
import ai.nuphos.android.data.serverCode
import ai.nuphos.android.data.serverStatus
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamMember
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

data class TeamMembersState(
    val members: List<TeamMember> = emptyList(),
    val invitations: List<TeamInvitation> = emptyList(),
    val loaded: Boolean = false,
    val refreshing: Boolean = false,
    /** What is being written (a member or invitation id, or [INVITE] / [LEAVE]), so the rest wait. */
    val busy: String? = null,
    val error: String? = null,
    val notice: String? = null,
)

/**
 * A team's members and the invitations it has sent. Who may be changed follows the server's rules,
 * and the server still decides: an answer that refuses is shown by its code.
 */
class TeamMembersStore(
    private val api: TeamMembersTransport,
    private val scope: CoroutineScope,
    private val selfId: String,
    private val ownerId: String?,
    /** The viewer is an admin of the team. */
    val canManage: Boolean,
    private val sourceCurrent: () -> Boolean,
    private val expired: () -> Unit,
    /** Called once the viewer has left the team. */
    private val onLeft: suspend () -> Unit,
    /** Messages for the page; absent in JVM tests, where they read as empty. */
    private val strings: android.content.res.Resources? = null,
    /** Runs a leave and its follow-up, which must outlive the page: the server may already have accepted it. */
    private val leaveScope: CoroutineScope = scope,
) {
    var state by mutableStateOf(TeamMembersState())
        private set
    private var generation = 0L
    private var job: Job? = null
    private fun text(id: Int, vararg args: Any): String = strings?.getString(id, *args).orEmpty()
    private fun current(ticket: Long) = generation == ticket && sourceCurrent()

    fun isOwner(member: TeamMember) = ownerId != null && member.id == ownerId

    /** An admin can change anyone but themselves and the owner. */
    fun canChange(member: TeamMember) = canManage && member.id != selfId && !isOwner(member)

    /** The owner has to hand the team over, or delete it, before leaving. */
    val canLeave: Boolean get() = selfId != ownerId

    fun refresh() {
        if (state.busy != null || state.refreshing || !sourceCurrent()) return
        val ticket = ++generation
        state = state.copy(refreshing = true, error = null)
        job = scope.launch {
            try {
                load(ticket)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (current(ticket)) fail(e, R.string.members_load_failed)
            } finally {
                if (current(ticket)) state = state.copy(refreshing = false)
            }
        }
    }

    fun close() {
        generation++
        job?.cancel(); job = null
        state = state.copy(busy = null, refreshing = false)
    }

    /** [onSent] runs when the invitation was created, so the form can clear. */
    fun invite(email: String, role: String, onSent: () -> Unit = {}) {
        val address = email.trim()
        if (!canManage) return
        if (!EMAIL.matches(address)) {
            if (state.busy == null) state = state.copy(error = text(R.string.members_err_invalid_email), notice = null)
            return
        }
        write(INVITE, R.string.members_err_invite) {
            val sent = api.invite(address, role)
            onSent()
            if (sent) text(R.string.members_invited, address) else text(R.string.members_invited_no_email, address)
        }
    }

    fun resend(invitation: TeamInvitation) {
        if (!canManage) return
        write(invitation.id, R.string.members_err_invite) {
            if (api.resend(invitation.id)) text(R.string.members_resent, invitation.inviteeEmail)
            else text(R.string.members_resent_no_email, invitation.inviteeEmail)
        }
    }

    fun cancel(invitation: TeamInvitation) {
        if (!canManage) return
        write(invitation.id, R.string.members_err_invite) {
            api.cancel(invitation.id)
            text(R.string.members_cancelled, invitation.inviteeEmail)
        }
    }

    fun setRole(member: TeamMember, role: String, roleName: String) {
        if (!canChange(member) || member.role == role) return
        write(member.id, R.string.members_err_member) {
            api.setRole(member.id, role)
            text(R.string.members_role_changed, member.displayName, roleName)
        }
    }

    fun remove(member: TeamMember) {
        if (!canChange(member)) return
        write(member.id, R.string.members_err_member) {
            api.remove(member.id)
            text(R.string.members_removed, member.displayName)
        }
    }

    private var leaveJob: Job? = null

    fun leave() {
        if (!canLeave) return
        if (state.busy != null || !sourceCurrent()) return
        val ticket = ++generation
        state = state.copy(busy = LEAVE, refreshing = false, error = null, notice = null)
        leaveJob = leaveScope.launch {
            try {
                api.leave()
                onLeft()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (current(ticket)) fail(e, R.string.members_err_leave)
            } finally {
                if (current(ticket)) state = state.copy(busy = null)
            }
        }
    }

    /** One write at a time. The lists are read again afterwards, as the server's answer is the truth. */
    private fun write(key: String, fallback: Int, action: suspend () -> String) {
        if (state.busy != null || !sourceCurrent()) return
        val ticket = ++generation
        state = state.copy(busy = key, refreshing = false, error = null, notice = null)
        job = scope.launch {
            try {
                val notice = action()
                if (!current(ticket)) return@launch
                state = state.copy(notice = notice)
                load(ticket)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (current(ticket)) {
                    fail(e, fallback)
                    // A refusal such as "already removed" means the lists are stale.
                    runCatching { load(ticket) }
                }
            } finally {
                if (current(ticket)) state = state.copy(busy = null)
            }
        }
    }

    private suspend fun load(ticket: Long) {
        val members = api.members()
        val invitations = api.invitations()
        if (current(ticket)) state = state.copy(members = members, invitations = invitations, loaded = true)
    }

    private fun fail(e: Exception, fallback: Int) {
        if (e is NuphosApi.Failure.Unauthorized) expired()
        else state = state.copy(error = errorText(e, fallback), notice = null)
    }

    private fun errorText(e: Exception, fallback: Int): String {
        val code = e.serverCode()
        val id = when {
            code == "cannot_change_owner_role" -> R.string.members_err_owner_role
            code == "cannot_change_self_role" -> R.string.members_err_self_role
            code == "cannot_remove_owner" -> R.string.members_err_owner_remove
            code == "cannot_remove_self" -> R.string.members_err_self_remove
            code == "cannot_remove_last_admin" -> R.string.members_err_last_admin
            code == "cannot_leave_as_owner" -> R.string.members_err_owner_leave
            code == "cannot_leave_as_last_admin" -> R.string.members_err_last_admin_leave
            code == "member_not_found" -> R.string.members_err_member_gone
            code == "invitation_not_found" -> R.string.members_err_invite_gone
            code == "invitation_already_exists" -> R.string.members_err_already_invited
            code == "resend_too_soon" -> R.string.members_err_resend_too_soon
            e.serverStatus() == 403 -> R.string.members_err_forbidden
            else -> fallback
        }
        return text(id)
    }

    companion object {
        const val INVITE = "invite"
        const val LEAVE = "leave"
        private val EMAIL = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
    }
}
