package ai.nuphos.android.livevoice

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi

/** The backend routes of a live voice call (#7168, #7249). */
interface LiveVoiceApiClient {
    suspend fun startCall(sessionId: String): LiveVoiceGrant
    suspend fun renewCall(callId: String): LiveVoiceGrant
    /** Tells the backend the call is over, with the usage the model reported; never throws. */
    suspend fun endCall(callId: String, usage: Map<String, Double>?)
}

/** Goes through the same request path as the rest of the chat API: base URL, bearer and client header. */
class LiveVoiceApi(private val token: String, private val teamId: String) : LiveVoiceApiClient {
    override suspend fun startCall(sessionId: String): LiveVoiceGrant =
        grant(call("POST", "voice-calls", JsonValue.obj("sessionId" to JsonValue.Str(sessionId))))

    override suspend fun renewCall(callId: String): LiveVoiceGrant =
        grant(call("POST", "voice-calls/${android.net.Uri.encode(callId)}/renew", JsonValue.obj()))

    override suspend fun endCall(callId: String, usage: Map<String, Double>?) {
        val body = if (usage.isNullOrEmpty()) JsonValue.obj()
            else JsonValue.obj("usage" to JsonValue.Obj(usage.mapValues { JsonValue.Number(it.value) }))
        try {
            call("POST", "voice-calls/${android.net.Uri.encode(callId)}/end", body, timeoutSeconds = 10)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
    }

    private fun grant(data: String): LiveVoiceGrant =
        LiveVoiceGrant.from(JsonValue.parse(data)) ?: throw NuphosApi.Failure.InvalidResponse

    private suspend fun call(method: String, path: String, body: JsonValue, timeoutSeconds: Long? = null): String = try {
        send(token, teamId, method, path, body, timeoutSeconds)
    } catch (e: AgentChatApi.Conflict.Other) {
        throw LiveVoiceProtocol.error(e.code, e.serverMessage, e.status)
    }

    companion object {
        /** `GET /teams/:teamId/voice-usage`, asked when a chat opens and when the app comes back; the call button shows when it answers. */
        suspend fun usage(token: String, teamId: String): LiveVoiceUsage {
            val data = try {
                send(token, teamId, "GET", "voice-usage", null)
            } catch (e: AgentChatApi.Conflict.Other) {
                throw LiveVoiceProtocol.error(e.code, e.serverMessage, e.status)
            }
            return LiveVoiceUsage.from(JsonValue.parse(data)) ?: throw NuphosApi.Failure.InvalidResponse
        }

        private suspend fun send(token: String, teamId: String, method: String, path: String, body: JsonValue?, timeoutSeconds: Long? = null) =
            AgentChatApi.send(method, "teams/${android.net.Uri.encode(teamId)}/$path", token, body = body,
                encodedPath = true, timeoutSeconds = timeoutSeconds)
    }
}
