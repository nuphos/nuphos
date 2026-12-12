package ai.nuphos.android.data

import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamInvitationsEnvelope
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.model.TeamMembersEnvelope
import java.net.URLEncoder

private typealias MembersSend = suspend (String, String, String, List<Pair<String, String>>, JsonValue?) -> String

/** A team's people and the invitations it has sent. Writes are for its admins, except [leave]. */
interface TeamMembersTransport {
    suspend fun members(): List<TeamMember>
    suspend fun invitations(): List<TeamInvitation>
    /** True when the invitation email went out. */
    suspend fun invite(email: String, role: String): Boolean
    /** True when the invitation email went out. */
    suspend fun resend(invitationId: String): Boolean
    suspend fun cancel(invitationId: String)
    suspend fun setRole(memberId: String, role: String)
    suspend fun remove(memberId: String)
    suspend fun leave()
}

private fun segment(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

class TeamMembersApi(
    private val token: String,
    teamId: String,
    private val send: MembersSend = AgentChatApi::send,
) : TeamMembersTransport {
    private val base = "teams/${segment(teamId)}"

    override suspend fun members(): List<TeamMember> =
        decode<TeamMembersEnvelope>(send("GET", "$base/members", token, emptyList(), null)).members.filterNot { it.isRemoved }

    override suspend fun invitations(): List<TeamInvitation> =
        decode<TeamInvitationsEnvelope>(send("GET", "$base/invitations", token, emptyList(), null)).invitations.filter { it.isPending }

    override suspend fun invite(email: String, role: String): Boolean = emailSent(send("POST", "$base/invitations", token, emptyList(),
        JsonValue.obj("inviteeEmail" to JsonValue.Str(email), "role" to JsonValue.Str(role))))

    override suspend fun resend(invitationId: String): Boolean =
        emailSent(send("POST", "$base/invitations/${segment(invitationId)}/resend", token, emptyList(), null))

    override suspend fun cancel(invitationId: String) {
        send("DELETE", "$base/invitations/${segment(invitationId)}", token, emptyList(), null)
    }

    override suspend fun setRole(memberId: String, role: String) {
        send("PATCH", "$base/members/${segment(memberId)}", token, emptyList(), JsonValue.obj("role" to JsonValue.Str(role)))
    }

    override suspend fun remove(memberId: String) {
        send("DELETE", "$base/members/${segment(memberId)}", token, emptyList(), null)
    }

    override suspend fun leave() {
        send("POST", "$base/leave", token, emptyList(), null)
    }

    /** A reply that does not say otherwise counts as sent. */
    private fun emailSent(raw: String): Boolean = JsonValue.parse(raw)?.get("emailSent")?.boolValue != false

    private inline fun <reified T> decode(raw: String): T =
        runCatching { Http.json.decodeFromString<T>(raw) }.getOrElse { throw NuphosApi.Failure.InvalidResponse }
}
