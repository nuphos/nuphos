package ai.nuphos.android.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.Words
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ByteString.Companion.encodeUtf8
import okio.Source
import okio.buffer
import java.io.IOException

/**
 * Seals what the app sends to a conversation of an end-to-end encrypted team and opens what it reads
 * (nuphos/nuphos#7149), so nothing above the network ever sees an envelope. Last on [Http.client]: what
 * other interceptors read and retry is already sealed. Without the team key a send is refused here.
 */
class TeamTextInterceptor(
    private val teams: TeamKeys = TeamKeys,
    /** A call of its own: while an answer is being read, its chain cannot carry another request. */
    private val ask: (Request) -> Response = { Http.client.newCall(it).execute() },
) : Interceptor {
    /**
     * A conversation's request; [action] is what follows its id, `chat` for a turn, `new` for a Bot or a chat, or
     * `names` for a request that is no conversation's: only titles and names open in its answer. Settings for a
     * computer's [agent], or its sign-in's answer, are one of those, with the computer for [sessionId] and its request
     * for [action].
     */
    private class Route(val method: String, val sessionId: String?, val action: String, val agent: String? = null) {
        val namesOnly get() = action == "new" || action == "names" || agent != null
        val seals get() = agent != null || when (action) {
            "chat", "new", "steer", "channel-messages", "answer", "resolve" -> method == "POST"
            "transcript" -> method == "PUT"
            "title", "instructions" -> method == "PATCH"
            else -> false
        }
    }

    private fun route(request: Request): Route? {
        val all = request.url.pathSegments.filter { it.isNotEmpty() }
        val path = all.dropWhile { it != "agent" }.drop(1)
        val settings = settings(request.method, path)
        // `local_<owner>_<device>[_<provider>[_<instance>]]`; without a provider it is Claude Code.
        val signIn = all.takeLast(4).takeIf {
            request.method == "POST" && it.firstOrNull() == "agent-runtimes" && it.drop(2) == listOf("login", "code")
        }?.get(1)?.split("_").orEmpty()
        return when {
            signIn.size > 2 -> Route("POST", signIn[2], "answerSignIn", agent = if (signIn.size > 3) signIn.last() else "claude-code")
            // A file stays as it is, and the vault's own requests are how the key is read. The team's own request
            // is how it is known to encrypt.
            "attachments" in all || "vault" in all || all.getOrNull(all.size - 2) == "teams" -> null
            path == listOf("chat") -> Route(request.method, null, "chat")
            path == listOf("bots") || path == listOf("channels") -> Route(request.method, null, "new")
            settings != null -> Route(request.method, path[1], settings, agent = path[3])
            path.firstOrNull() != "conversations" -> Route(request.method, null, "names")
            path.getOrNull(2) == "decisions" -> Route(request.method, path[1], path.last())
            // A chat read through a Bot in it: its words are sealed for the chat, not for the Bot.
            path.getOrNull(2) == "guest-chats" -> Route(request.method, path.getOrNull(3) ?: path[1], "guest-chats")
            else -> Route(request.method, path.getOrNull(1), path.getOrNull(2).orEmpty())
        }
    }

    /** What a computer calls the request that brings it settings, if `agent/`[path] does. */
    private fun settings(method: String, path: List<String>) = when {
        path.firstOrNull() != "devices" || path.getOrNull(2) != "agents" -> null
        method == "PUT" && path.drop(3) == listOf("custom") -> "setCustomAgent"
        method == "PUT" && path.drop(4) == listOf("custom-provider") -> "setCustomProvider"
        method == "POST" && path.drop(4) == listOf("custom-provider", "check") -> "checkCustomProvider"
        else -> null
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val route = route(request) ?: return chain.proceed(request)
        val body = if (route.seals) parse(Buffer().also { request.body?.writeTo(it) }.readUtf8()) as? JsonObject else null
        val teamId = request.url.queryParameter("teamId") ?: body?.text("teamId")
            ?: request.url.pathSegments.dropWhile { it != "teams" }.getOrNull(1)
            // Without its team, whether to seal a send is unknown.
            ?: return if (route.seals) refused(request, Words(R.string.team_text_send_failed)) else chain.proceed(request)
        val sessionId = route.sessionId ?: body?.text("id").orEmpty()
        var sent = request

        if (body != null) {
            // Decided once for the whole request.
            val encrypted = teams.encrypts(teamId) || run {
                val team = chain.proceed(teamRequest(request, teamId))
                if (!team.isSuccessful) return team
                encrypts(team, teamId)
            }
            if (encrypted) {
                // A sentence standing for a message this phone could not open must not replace it.
                if (TeamText.UNREADABLE in body.toString()) return refused(request, Words(R.string.team_text_send_failed))
                val held = teams.keys(teamId, emptySet(), sending = true)
                held.missing?.let { return refused(request, Words(it.send)) }
                val text = TeamText(teamId, held.keys) { "" }
                val sealed = route.agent?.let { agent ->
                    val beside = body.filterKeys { it == "teamId" || it == "label" || it == "attemptId" }
                    val settings = text.sealSettings(JsonObject(body - beside.keys), sessionId, route.action, agent)
                    JsonObject(beside + ("sealed" to JsonPrimitive(settings)))
                } ?: seal(body, route.action, text, sessionId)
                sent = request.newBuilder().method(request.method, sealed.toString().toRequestBody(Http.jsonMedia)).build()
            }
        }
        // Asked only once an envelope is seen: anyone can type one, so it says nothing about the team.
        val encrypted by lazy {
            teams.encrypts(teamId) || ask(teamRequest(request, teamId)).let { team ->
                if (!team.isSuccessful) team.use { throw IOException("Nuphos answered ${it.code} about this team.") }
                encrypts(team, teamId)
            }
        }
        return opened(chain.proceed(sent), teamId, sessionId.takeUnless { route.namesOnly }) { encrypted }
    }

    private fun seal(body: JsonObject, action: String, text: TeamText, sessionId: String): JsonObject {
        fun words(value: JsonElement, seal: (String) -> String = { text.seal(it, sessionId) }) =
            value.string()?.takeIf { it.isNotEmpty() }?.let { JsonPrimitive(seal(it)) } ?: value
        // The server records what was picked as one text, so it leaves as one.
        fun answer(said: JsonObject): JsonObject {
            val picked = (said["choices"] as? JsonArray).orEmpty().mapNotNull { it.string() }
            val typed = said.text("text").orEmpty()
            if (picked.isEmpty() || typed.isEmpty() && picked.singleOrNull() in SERVER_OPTIONS) return said
            return JsonObject(said - "choices" + ("text" to JsonPrimitive(typed.ifEmpty { picked.joinToString(", ") })))
        }
        return JsonObject(answer(body).mapValues { (key, value) ->
            when {
                key == "messages" && value is JsonArray -> JsonArray(value.map { text.sealMessage(it, sessionId) })
                // One made from the history can be a whole message.
                key == "title" || key == "instructions" -> words(value) { text.sealName(if (action == "transcript") it.take(120) else it) }
                key == "text" || key == "reason" -> words(value)
                key == "questions" && value is JsonArray -> JsonArray(value.map { one ->
                    if (one is JsonObject) JsonObject(answer(one).mapValues { (k, v) -> if (k == "text") words(v) else v }) else one
                })
                else -> value
            }
        })
    }

    private fun opened(response: Response, teamId: String, sessionId: String?, encrypted: () -> Boolean): Response {
        val type = response.body.contentType()
        fun open(json: String): String? {
            if (sessionId == null && TeamText.NAMED !in json) return null
            val versions = TeamText.versions(json)
            if (versions.isEmpty()) return null
            val value = parse(json) ?: return null
            if (!encrypted()) return null
            val held = teams.keys(teamId, versions)
            return TeamText(teamId, held.keys) { why ->
                Words(if (why == TeamText.Why.NoKey) (held.missing ?: TeamKeys.Missing.NoAccess).read else R.string.team_text_elsewhere)
            }.open(value, sessionId).toString()
        }
        return when (type?.subtype) {
            "event-stream" -> response.newBuilder().body(
                Lines(response.body.source()) { line ->
                    if (!line.startsWith("data:")) return@Lines line
                    val data = TeamText.unmarked(line)
                    open(data.removePrefix("data:"))?.let { "data: $it\n" } ?: data
                }.buffer().asResponseBody(type),
            ).build()
            "json" -> {
                val source = response.body.source().apply { request(Long.MAX_VALUE) }
                if (source.buffer.indexOf(MARK) < 0 && source.buffer.indexOf(UNREADABLE) < 0) return response
                val json = TeamText.unmarked(response.body.string())
                response.newBuilder().body((open(json) ?: json).toResponseBody(type)).build()
            }
            else -> response
        }
    }

    private fun teamRequest(request: Request, teamId: String): Request {
        val path = request.url.pathSegments.takeWhile { it != "agent" && it != "teams" } + listOf("teams", teamId)
        val url = request.url.newBuilder().query(null).encodedPath("/")
        path.forEachIndexed { at, part -> if (at == 0) url.setPathSegment(0, part) else url.addPathSegment(part) }
        return request.newBuilder().url(url.build()).get()
            .header("Accept", "application/json").build()
    }

    /** The team's own state, the only thing that marks it as encrypted. */
    private fun encrypts(team: Response, teamId: String): Boolean {
        val reply = parse(team.use { it.body.string() }) as? JsonObject
            ?: throw IOException("Nuphos returned something we could not read.")
        val state = (reply["encryption"] as? JsonObject)?.text("state") ?: "off"
        return (state != "off").also { if (it) teams.markEncrypted(teamId) }
    }

    /** An answer as the server would refuse it, so the composer keeps its words and nothing is sent again. */
    private fun refused(request: Request, message: String) = Response.Builder()
        .request(request).protocol(Protocol.HTTP_1_1).code(422).message("Not sent")
        .body(buildJsonObject { putJsonObject("error") { put("code", "team_key_missing"); put("message", message) } }
            .toString().toResponseBody(Http.jsonMedia))
        .build()

    /** A stream handed on line by line, each as [open] gives it. */
    private class Lines(private val from: BufferedSource, private val open: (String) -> String) : Source {
        private val ready = Buffer()
        override fun read(sink: Buffer, byteCount: Long): Long {
            if (ready.exhausted()) {
                val end = from.indexOf('\n'.code.toByte())
                if (end < 0) from.readAll(ready) else ready.writeUtf8(open(from.readUtf8(end + 1)))
            }
            return ready.read(sink, byteCount)
        }
        override fun timeout() = from.timeout()
        override fun close() = from.close()
    }

    private companion object {
        val MARK = "e2e1.".encodeUtf8()
        val UNREADABLE = TeamText.UNREADABLE.encodeUtf8()
        /** The options the server writes on a card and acts on (`apps/backend/src/lib/agent/tools-skilled/server-options.ts`). */
        val SERVER_OPTIONS = setOf("I'm done", "Skip", "Approve", "Cancel")
        fun parse(json: String): JsonElement? = runCatching { Http.json.parseToJsonElement(json) }.getOrNull()
        fun JsonElement.string() = (this as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        fun JsonObject.text(key: String) = get(key)?.string()
    }
}
