package ai.nuphos.android.data

import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.Plan
import ai.nuphos.android.model.Words
import ai.nuphos.android.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.Instant
import java.util.Locale

object AgentChatApi {
    data class ChatRequest(
        val id: String,
        val teamId: String,
        val messages: List<ChatMessage>,
        val baseIndex: Int? = null,
        val streamId: String,
        val resume: Boolean? = null,
        val resumeFrom: Int? = null,
        val continueAfterInterruption: Boolean? = null,
        val resumeReason: String? = null,
        val permissionMode: String? = null,
        val credentialAccess: JsonValue? = null,
        val clientCapabilities: Map<String, Boolean>? = null,
        val runtimeId: String? = null,
        val agentRuntime: String? = null,
        val initialSessionConfig: Map<String, String>? = null,
    )

    fun chatRequest(token: String, body: ChatRequest): Request {
        val json = Http.json.encodeToString(ChatRequestBody.serializer(), ChatRequestBody.from(body))
        return Request.Builder()
            .url("${NuphosApi.baseUrl(token)}/agent/chat")
            .post(json.toRequestBody(Http.jsonMedia))
            .header("Authorization", "Bearer $token")
            .header("Accept", "text/event-stream")
            .header("Accept-Encoding", "identity")
            .header("x-atlas-client", Http.clientHeader())
            .header("x-atlas-locale", Locale.getDefault().toLanguageTag())
            .header("x-atlas-url", "/teams/${body.teamId}/agent/${body.id}")
            .build()
    }

    /**
     * Sends one message from outside the chat screen: a notification reply. The
     * server reads the history itself, queues behind a running turn, and keeps
     * the turn going after this returns, so only the headers are awaited.
     */
    fun reply(token: String, teamId: String, sessionId: String, text: String): Boolean {
        val body = ChatRequest(
            id = sessionId, teamId = teamId, messages = listOf(ChatMessage.user(text)),
            streamId = java.util.UUID.randomUUID().toString(),
        )
        return Http.client.newCall(chatRequest(token, body)).execute().use { it.isSuccessful }
    }

    @Serializable
    private data class ChatRequestBody(
        val id: String,
        val teamId: String,
        val messages: List<ChatMessage>,
        val baseIndex: Int? = null,
        val streamId: String,
        val resume: Boolean? = null,
        val resumeFrom: Int? = null,
        val continueAfterInterruption: Boolean? = null,
        val resumeReason: String? = null,
        val permissionMode: String? = null,
        val credentialAccess: JsonValue? = null,
        val clientCapabilities: Map<String, Boolean>? = null,
        val runtimeId: String? = null,
        val agentRuntime: String? = null,
        val initialSessionConfig: Map<String, String>? = null,
    ) {
        companion object {
            fun from(body: ChatRequest) = ChatRequestBody(
                id = body.id,
                teamId = body.teamId,
                messages = body.messages,
                baseIndex = body.baseIndex,
                streamId = body.streamId,
                resume = body.resume,
                resumeFrom = body.resumeFrom,
                continueAfterInterruption = body.continueAfterInterruption,
                resumeReason = body.resumeReason,
                permissionMode = body.permissionMode,
                credentialAccess = body.credentialAccess,
                clientCapabilities = body.clientCapabilities,
                runtimeId = body.runtimeId,
                agentRuntime = body.agentRuntime,
                initialSessionConfig = body.initialSessionConfig,
            )
        }
    }

    suspend fun abort(token: String, streamId: String) {
        runCatching {
            send("POST", "agent/chat/$streamId/abort", token)
        }
    }

    suspend fun putTranscript(
        token: String,
        teamId: String,
        sessionId: String,
        title: String,
        messages: List<ChatMessage>,
        baseIndex: Int?,
    ): String? {
        val payload = JsonValue.Obj(
            buildMap {
                put("title", JsonValue.Str(title))
                put("messages", JsonValue.Arr(messages.map { Http.json.decodeFromString(JsonValue.serializer(), Http.json.encodeToString(ChatMessage.serializer(), it)) }))
                put("teamId", JsonValue.Str(teamId))
                if ((baseIndex ?: 0) > 0) put("baseIndex", JsonValue.Number(baseIndex!!.toDouble()))
            },
        )
        val result = JsonValue.parse(send("PUT", "agent/conversations/$sessionId/transcript", token, listOf("teamId" to teamId), payload))
        return result?.get("skipped")?.stringValue
    }

    suspend fun feedback(token: String, teamId: String, sessionId: String, messageId: String, rating: String?, comment: String? = null) {
        val validMessageId = NuphosApi.requirePathId(messageId)
        val payload = JsonValue.Obj(
            buildMap {
                rating?.let { put("rating", JsonValue.Str(it)) } ?: put("rating", JsonValue.Null)
                comment?.let { put("comment", JsonValue.Str(it)) } ?: put("comment", JsonValue.Null)
                put("teamId", JsonValue.Str(teamId))
            },
        )
        send("POST", "agent/conversations/$sessionId/messages/$validMessageId/feedback", token, listOf("teamId" to teamId), payload)
    }

    /**
     * `PUT` adds and `DELETE` removes the viewer's [emoji] on a message:
     * `/agent/conversations/:id/messages/:messageId/reactions/:emoji`. The emoji is one path segment.
     */
    suspend fun setReaction(token: String, teamId: String, sessionId: String, messageId: String, emoji: String, add: Boolean) {
        val validMessageId = NuphosApi.requirePathId(messageId)
        send(if (add) "PUT" else "DELETE", "agent/conversations/$sessionId/messages/$validMessageId/reactions/$emoji", token, listOf("teamId" to teamId))
    }

    /**
     * `POST /agent/conversations/:id/secrets`: the value goes to a file on the
     * agent's runtime, and only its path comes back.
     */
    suspend fun saveSecret(token: String, teamId: String, sessionId: String, name: String, value: String): String {
        val data = send("POST", "agent/conversations/$sessionId/secrets", token, listOf("teamId" to teamId),
            JsonValue.obj("name" to JsonValue.Str(name), "value" to JsonValue.Str(value)))
        return JsonValue.parse(data)?.get("path")?.stringValue ?: throw NuphosApi.Failure.InvalidResponse
    }

    /** `POST /agent/conversations/:id/decisions/:requestId/resolve`: marks a question answered. */
    suspend fun resolveDecision(token: String, teamId: String, sessionId: String, requestId: String) {
        send("POST", "agent/conversations/$sessionId/decisions/$requestId/resolve", token, listOf("teamId" to teamId),
            JsonValue.obj("resolution" to JsonValue.Str("answered")))
    }

    /**
     * `POST …/decisions/:requestId/resolve` as dismissed: the question is closed, and the agent that asked
     * is told who dismissed it, and [reason] when one is given.
     */
    suspend fun dismissDecision(token: String, teamId: String, sessionId: String, requestId: String, reason: String?) {
        send("POST", "agent/conversations/$sessionId/decisions/$requestId/resolve", token,
            listOf("teamId" to teamId), dismissBody(reason))
    }

    internal fun dismissBody(reason: String?) = JsonValue.Obj(buildMap {
        put("resolution", JsonValue.Str("dismissed"))
        reason?.trim()?.takeIf { it.isNotEmpty() }?.let { put("reason", JsonValue.Str(it)) }
    })

    /**
     * `POST …/decisions/:requestId/snooze`: its owner sets the question aside until [until], at most 30 days
     * ahead, or brings it back with null. It stays open and the agent is not told.
     */
    suspend fun snoozeDecision(token: String, teamId: String, sessionId: String, requestId: String, until: Instant?) {
        send("POST", "agent/conversations/$sessionId/decisions/$requestId/snooze", token,
            listOf("teamId" to teamId), snoozeBody(until))
    }

    internal fun snoozeBody(until: Instant?) = JsonValue.obj("until" to (until?.let { JsonValue.Str(it.toString()) } ?: JsonValue.Null))

    suspend fun activatePolicyRule(token: String, ruleId: String) {
        send("POST", "agent/auto-mode/policy/rules/$ruleId/activate", token)
    }

    suspend fun deletePolicyRule(token: String, ruleId: String) {
        send("DELETE", "agent/auto-mode/policy/rules/$ruleId", token)
    }

    suspend fun bypass(token: String, sessionId: String): Boolean {
        val data = send("GET", "agent/auto-mode/bypass", token, listOf("sessionId" to sessionId))
        val json = JsonValue.parse(data) ?: return false
        return json["bypass"]?.boolValue ?: false
    }

    suspend fun setBypass(token: String, sessionId: String, bypass: Boolean) {
        send(
            "PUT",
            "agent/auto-mode/bypass",
            token,
            body = JsonValue.obj("sessionId" to JsonValue.Str(sessionId), "bypass" to JsonValue.Bool(bypass)),
        )
    }

    suspend fun plan(token: String, teamId: String, planId: String): Plan {
        val validPlanId = NuphosApi.requirePathId(planId)
        val data = send("GET", "agent/plans/$validPlanId", token, listOf("teamId" to teamId))
        return decodePlan(data)
    }

    suspend fun updatePlan(token: String, teamId: String, planId: String, status: String): Plan {
        val validPlanId = NuphosApi.requirePathId(planId)
        val data = send(
            "PATCH",
            "agent/plans/$validPlanId",
            token,
            listOf("teamId" to teamId),
            JsonValue.obj("status" to JsonValue.Str(status), "teamId" to JsonValue.Str(teamId)),
        )
        return decodePlan(data)
    }

    private fun decodePlan(data: String): Plan {
        val json = JsonValue.parse(data) ?: throw NuphosApi.Failure.InvalidResponse
        return Plan.from(json["plan"] ?: json) ?: throw NuphosApi.Failure.InvalidResponse
    }

    sealed class Conflict : Exception() {
        data class TranscriptOutOfSync(val storedMessageCount: Int?) : Conflict() {
            override val message: String get() = Words(R.string.convtext_conflict_out_of_sync)
        }
        data object StreamNotResumable : Conflict() {
            private fun readResolve(): Any = StreamNotResumable
            override val message: String get() = Words(R.string.convtext_conflict_not_resumable)
        }
        data object StreamConflict : Conflict() {
            private fun readResolve(): Any = StreamConflict
            override val message: String get() = Words(R.string.convtext_conflict_stream)
        }
        data object ConversationBusy : Conflict() {
            private fun readResolve(): Any = ConversationBusy
            override val message: String get() = Words(R.string.convtext_conflict_busy)
        }
        data class Other(val code: String?, val serverMessage: String, val status: Int) : Conflict() {
            override val message = serverMessage
        }
        /** The conversation's runtime can't take a turn; another runtime gets past it. */
        data class RuntimeBlocked(val code: String) : Conflict() {
            override val message: String get() = Words(RUNTIME_BLOCKED.getValue(code))
            /** Someone else may get past it for the viewer, by signing the agent in. */
            val signedOut: Boolean get() = code == "runtime_login_required"
        }
    }

    /** Said on a phone, which has a Runtimes page of its own; the same words as iOS. */
    private val RUNTIME_BLOCKED = mapOf(
        "runtime_login_required" to R.string.convtext_runtime_signed_out,
        "runtime_disabled" to R.string.convtext_runtime_disabled,
        "runtime_not_found" to R.string.convtext_runtime_not_found,
        "runtime_offline" to R.string.convtext_runtime_offline,
    )

    /**
     * Whether [row] offers to ask whoever can sign the agent in: the signed-out error line, or the
     * message that error refused, which shows in place of the line (#6055).
     */
    fun asksSignIn(row: ai.nuphos.android.model.ChatRow, signedOut: Boolean): Boolean =
        signedOut && (row is ai.nuphos.android.model.ChatRow.Failed || (row is ai.nuphos.android.model.ChatRow.Hint && row.isError))

    /**
     * Who signs this agent in when the viewer can't, as the backend decides: a
     * computer's agent anyone the computer is listed for (its owner and everyone it is
     * shared with), a team's agent an administrator. Null when the viewer can sign it
     * in themselves. The computer is read as the Runtimes page reads it, from [devices]
     * (null until read): one not listed yet, the viewer may not sign in.
     */
    fun signInAsk(runtimeId: String?, runtimes: List<AgentRuntime>?, devices: List<RuntimeDevice>?, isAdministrator: Boolean): String? {
        if (runtimeId == null) return null
        if (runtimeId.startsWith("local_")) {
            val deviceId = runtimes?.firstOrNull { it.id == runtimeId }?.local?.deviceId
            val listed = devices?.any { it.id == deviceId } == true
            return if (listed) null else Words(R.string.convtext_ask_owner)
        }
        return if (isAdministrator) null else Words(R.string.convtext_ask_admin)
    }

    /** What [row] asks, when it is the refused message or the error line and the agent is signed out (#6055). */
    fun signInAsk(row: ai.nuphos.android.model.ChatRow, signedOut: Boolean, runtimeId: String?, runtimes: List<AgentRuntime>?,
                  devices: List<RuntimeDevice>?, isAdministrator: Boolean): String? =
        if (asksSignIn(row, signedOut)) signInAsk(runtimeId, runtimes, devices, isAdministrator) else null

    /**
     * `POST /teams/:id/agent-runtimes/:runtimeId/sign-in-requests`: asks whoever can
     * sign this conversation's agent in, through their Inbox and a push. Answers
     * with whom it asked.
     */
    suspend fun runtimeSignInAsk(token: String, teamId: String, runtimeId: String, sessionId: String): String {
        val data = send("POST", "teams/$teamId/agent-runtimes/$runtimeId/sign-in-requests", token,
            body = JsonValue.obj("sessionId" to JsonValue.Str(sessionId)))
        return JsonValue.parse(data)?.get("askedName")?.stringValue ?: throw NuphosApi.Failure.InvalidResponse
    }

    fun conflict(status: Int, body: String?): Conflict {
        var code: String? = null
        var message = body ?: Words(R.string.convtext_server_status, status)
        var stored: Int? = null
        body?.let { JsonValue.parse(it) }?.let { json ->
            val error = json["error"] ?: json
            code = error["code"]?.stringValue
            message = error["message"]?.stringValue ?: message
            stored = error["details"]?.get("storedMessageCount")?.numberValue?.toInt()
        }
        return when (code) {
            "transcript_out_of_sync" -> Conflict.TranscriptOutOfSync(stored)
            "stream_not_resumable" -> Conflict.StreamNotResumable
            "stream_conflict" -> Conflict.StreamConflict
            "conversation_busy" -> Conflict.ConversationBusy
            in RUNTIME_BLOCKED -> Conflict.RuntimeBlocked(code!!)
            else -> Conflict.Other(code, message, status)
        }
    }

    data class QueuedMessage(val id: String, val mine: Boolean, val text: String)

    /** The agent's usage limit holds the queue until [until], when the server knows the reset. */
    data class UsageHold(val until: String?)

    /** The session queue in run order, and the usage hold on it, if any. */
    data class Queue(val messages: List<QueuedMessage>, val held: UsageHold? = null)

    suspend fun queue(token: String, teamId: String, sessionId: String): Queue {
        return decodeQueue(send("GET", "agent/conversations/$sessionId/queue", token, listOf("teamId" to teamId)))
    }

    internal fun decodeQueue(data: String): Queue {
        val json = JsonValue.parse(data) ?: throw NuphosApi.Failure.InvalidResponse
        val messages = json["messages"]?.arrayValue?.map { entry ->
            QueuedMessage(entry["id"]?.stringValue ?: throw NuphosApi.Failure.InvalidResponse,
                entry["mine"]?.boolValue == true, entry["text"]?.stringValue.orEmpty())
        } ?: throw NuphosApi.Failure.InvalidResponse
        // Only a usage limit holds the queue; a reason this build does not know is not shown.
        val held = json["held"]?.takeIf { it["reason"]?.stringValue == "usage_limit" }
            ?.let { UsageHold(it["until"]?.stringValue) }
        return Queue(messages, held)
    }

    data class QueueRecall(val text: String, val files: List<ai.nuphos.android.model.ChatPart.File> = emptyList())

    suspend fun unqueue(token: String, teamId: String, sessionId: String, messageId: String): QueueRecall {
        val validMessageId = NuphosApi.requirePathId(messageId)
        return decodeQueueRecall(send("DELETE", "agent/conversations/$sessionId/queue/$validMessageId", token, listOf("teamId" to teamId)))
    }

    internal fun decodeQueueRecall(data: String): QueueRecall {
        val json = JsonValue.parse(data) ?: throw NuphosApi.Failure.InvalidResponse
        if (json["ok"]?.boolValue != true) throw NuphosApi.Failure.InvalidResponse
        val fallback = json["text"]?.stringValue ?: throw NuphosApi.Failure.InvalidResponse
        val parts = json["message"]?.get("parts")?.arrayValue
        val text = parts?.filter { it["type"]?.stringValue == "text" }?.joinToString("\n") { it["text"]?.stringValue.orEmpty() } ?: fallback
        val files = parts.orEmpty().filter { it["type"]?.stringValue == "file" }.map {
            ai.nuphos.android.model.ChatPart.File(it["mediaType"]?.stringValue.orEmpty(), it["filename"]?.stringValue,
                it["url"]?.stringValue ?: throw NuphosApi.Failure.InvalidResponse)
        }
        return QueueRecall(text, files)
    }

    /**
     * `PATCH /agent/conversations/:id/credentials`: the conversation's credential selection, as its
     * owner sets it. Keys left out keep their stored value; the server answers an open integration
     * question the selection now covers, and tells the agent.
     */
    suspend fun updateCredentials(token: String, teamId: String, sessionId: String, credentialAccess: JsonValue) {
        send("PATCH", "agent/conversations/$sessionId/credentials", token, listOf("teamId" to teamId),
            JsonValue.Obj(mapOf("teamId" to JsonValue.Str(teamId), "credentialAccess" to credentialAccess)))
    }

    internal suspend fun send(
        method: String,
        path: String,
        token: String,
        query: List<Pair<String, String>> = emptyList(),
        body: JsonValue? = null,
        encodedPath: Boolean = false,
        /** A ZIP to send instead of [body], as the Bot import takes (iOS `zipBody`). */
        zip: ByteArray? = null,
        /** An image to send instead of [body], as a Bot's photo is uploaded (iOS `imageBody`). */
        image: ByteArray? = null,
        /** Overrides the client's read timeout, for a slow call such as applying a Bot import. */
        timeoutSeconds: Long? = null,
    ): String = withContext(Dispatchers.IO) {
        NuphosApi.requireSafeRequestPath(path)
        val url = NuphosApi.baseUrl(token).toHttpUrl().newBuilder().apply {
            if (encodedPath) addEncodedPathSegments(path) else addPathSegments(path)
            query.forEach { (k, v) -> addQueryParameter(k, v) }
        }.build()
        val builder = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .header("x-atlas-client", Http.clientHeader())
        val payload = zip?.toRequestBody("application/zip".toMediaType())
            ?: image?.toRequestBody("application/octet-stream".toMediaType())
            ?: body?.let { Http.json.encodeToString(JsonValue.serializer(), it).toRequestBody(Http.jsonMedia) }
        builder.method(method, if (method == "GET" || method == "HEAD") null else (payload ?: "".toRequestBody(null)))
        val client = timeoutSeconds?.let { Http.client.newBuilder().readTimeout(it, java.util.concurrent.TimeUnit.SECONDS).build() } ?: Http.client
        client.newCall(builder.build()).execute().use { response ->
            val text = response.body.string()
            when {
                response.isSuccessful -> text
                response.code == 401 -> throw NuphosApi.Failure.Unauthorized
                else -> throw conflict(response.code, text)
            }
        }
    }
}
