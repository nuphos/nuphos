package ai.nuphos.android.data

import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamInvitationsEnvelope
import java.net.URLEncoder

private typealias Send = suspend (String, String, String, List<Pair<String, String>>, JsonValue?) -> String

/** What the person invited does with their own invitations. */
interface InvitationsTransport {
    /** The invitations still waiting for an answer, newest first. */
    suspend fun pending(): List<TeamInvitation>
    suspend fun accept(id: String)
    suspend fun reject(id: String)
}

/** `GET /invitations` and `POST /invitations/:id/accept|reject`, with the account token. */
class InvitationsApi(
    private val token: String,
    private val send: Send = AgentChatApi::send,
) : InvitationsTransport {
    override suspend fun pending(): List<TeamInvitation> {
        val raw = send("GET", "invitations", token, emptyList(), null)
        val envelope = runCatching { Http.json.decodeFromString<TeamInvitationsEnvelope>(raw) }
            .getOrElse { throw NuphosApi.Failure.InvalidResponse }
        return envelope.invitations.filter { it.isPending }
    }

    override suspend fun accept(id: String) = answer(id, "accept")

    override suspend fun reject(id: String) = answer(id, "reject")

    private suspend fun answer(id: String, verb: String) {
        send("POST", "invitations/${URLEncoder.encode(id, "UTF-8")}/$verb", token, emptyList(), null)
    }
}

/** The server's error code on a failed call, such as `invitation_not_found`, or null. */
internal fun Throwable.serverCode(): String? = (this as? AgentChatApi.Conflict.Other)?.code
