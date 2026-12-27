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
class TeamTextInterceptor(private val teams: TeamKeys = TeamKeys) : Interceptor {
    /** A conversation's request; [action] is what follows its id, or `chat` for a turn. */
    private class Route(val method: String, val sessionId: String?, val action: String) {
        val seals get() = when (action) {
            "chat", "steer", "channel-messages", "answer", "resolve" -> method == "POST"
            "transcript" -> method == "PUT"
            "title" -> method == "PATCH"
            else -> false
        }
    }

    private fun route(request: Request): Route? {
        val path = request.url.pathSegments.dropWhile { it != "agent" }.drop(1).filter { it.isNotEmpty() }
        return when {
            path == listOf("chat") -> Route(request.method, null, "chat")
            path.firstOrNull() != "conversations" || "attachments" in path -> null
            path.getOrNull(2) == "decisions" -> Route(request.method, path[1], path.last())
            else -> Route(request.method, path.getOrNull(1), path.getOrNull(2).orEmpty())
        }
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val route = route(request) ?: return chain.proceed(request)
        val body = if (route.seals) parse(Buffer().also { request.body?.writeTo(it) }.readUtf8()) as? JsonObject else null
        val teamId = request.url.queryParameter("teamId") ?: body?.text("teamId") ?: return chain.proceed(request)
        val sessionId = route.sessionId ?: body?.text("id").orEmpty()
        var sent = request

        if (body != null) {
            if (!teams.encrypts(teamId)) {
                val team = chain.proceed(teamRequest(request, teamId))
                if (!team.isSuccessful) return team
                if (encrypts(team.use { it.body.string() })) teams.markEncrypted(teamId)
            }
            if (teams.encrypts(teamId)) {
                // A sentence standing for a message this phone could not open must not replace it.
                if (TeamText.UNREADABLE in body.toString()) return refused(request, Words(R.string.team_text_send_failed))
                val held = teams.keys(teamId, emptySet(), sending = true)
                held.missing?.let { return refused(request, Words(it.send)) }
                val sealed = seal(body, route.action, TeamText(teamId, held.keys) { "" }, sessionId).toString()
                sent = request.newBuilder().method(request.method, sealed.toRequestBody(Http.jsonMedia)).build()
            }
        }
        return opened(chain.proceed(sent), teamId, sessionId)
    }

    private fun seal(body: JsonObject, action: String, text: TeamText, sessionId: String): JsonObject {
        fun words(value: JsonElement, key: String? = null) =
            value.string()?.takeIf { it.isNotEmpty() }?.let { JsonPrimitive(text.seal(it, sessionId, key)) } ?: value
        return JsonObject(body.mapValues { (key, value) ->
            when {
                key == "messages" && value is JsonArray -> JsonArray(value.map { text.sealMessage(it, sessionId) })
                // A title made from the history: the server keeps none in plaintext.
                key == "title" -> if (action == "transcript") JsonPrimitive("") else words(value, "title")
                key == "text" || key == "reason" -> words(value)
                key == "questions" && value is JsonArray -> JsonArray(value.map { one ->
                    if (one is JsonObject) JsonObject(one.mapValues { (k, v) -> if (k == "text") words(v) else v }) else one
                })
                else -> value
            }
        })
    }

    private fun opened(response: Response, teamId: String, sessionId: String): Response {
        val type = response.body.contentType()
        fun open(json: String): String? {
            val versions = TeamText.versions(json)
            if (versions.isEmpty()) return null
            val value = parse(json) ?: return null
            teams.markEncrypted(teamId)
            val held = teams.keys(teamId, versions)
            return TeamText(teamId, held.keys) { why ->
                Words(if (why == TeamText.Why.NoKey) (held.missing ?: TeamKeys.Missing.NoAccess).read else R.string.team_text_elsewhere)
            }.open(value, sessionId).toString()
        }
        return when (type?.subtype) {
            "event-stream" -> response.newBuilder().body(
                Lines(response.body.source()) { line ->
                    if (!line.startsWith("data:")) line else open(line.removePrefix("data:"))?.let { "data: $it\n" } ?: line
                }.buffer().asResponseBody(type),
            ).build()
            "json" -> {
                val source = response.body.source().apply { request(Long.MAX_VALUE) }
                if (source.buffer.indexOf(MARK) < 0) return response
                val json = response.body.string()
                response.newBuilder().body((open(json) ?: json).toResponseBody(type)).build()
            }
            else -> response
        }
    }

    private fun teamRequest(request: Request, teamId: String): Request {
        val path = request.url.pathSegments.takeWhile { it != "agent" } + listOf("teams", teamId)
        val url = request.url.newBuilder().query(null).encodedPath("/")
        path.forEachIndexed { at, part -> if (at == 0) url.setPathSegment(0, part) else url.addPathSegment(part) }
        return request.newBuilder().url(url.build()).get()
            .header("Accept", "application/json").build()
    }

    private fun encrypts(team: String): Boolean {
        val reply = parse(team) as? JsonObject ?: throw IOException("Nuphos returned something we could not read.")
        val encryption = reply["encryption"] as? JsonObject
        return (encryption?.text("state") ?: "off") != "off"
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
        fun parse(json: String): JsonElement? = runCatching { Http.json.parseToJsonElement(json) }.getOrNull()
        fun JsonElement.string() = (this as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        fun JsonObject.text(key: String) = get(key)?.string()
    }
}
