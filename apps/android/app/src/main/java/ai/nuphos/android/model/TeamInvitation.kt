package ai.nuphos.android.model

import kotlinx.serialization.Serializable

/** The team an invitation is to, as `GET /invitations` names it. */
@Serializable
data class InvitationTeam(val id: String, val name: String = "", val avatarUrl: String? = null)

/** An invitation to a team, as the backend serializes it for both the invitee and the team's admins. */
@Serializable
data class TeamInvitation(
    val id: String,
    val teamId: String = "",
    val team: InvitationTeam? = null,
    val inviterId: String = "",
    val inviteeEmail: String = "",
    val role: String? = null,
    val invitedAt: String? = null,
    val acceptedAt: String? = null,
    val rejectedAt: String? = null,
) {
    /** Neither accepted nor declined (an admin cancelling one declines it on the invitee's behalf). */
    val isPending: Boolean get() = acceptedAt == null && rejectedAt == null

    val teamName: String get() = team?.name.orEmpty()
}

@Serializable
data class TeamInvitationsEnvelope(val invitations: List<TeamInvitation> = emptyList())
