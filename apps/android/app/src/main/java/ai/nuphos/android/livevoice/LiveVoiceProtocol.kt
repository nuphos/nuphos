package ai.nuphos.android.livevoice

import ai.nuphos.android.data.JsonValue
import java.time.Instant
import java.util.Base64
import okhttp3.HttpUrl
import okhttp3.Request

/** One stretch of a live voice call: a short-lived Gemini Live token the backend minted (#7168). */
data class LiveVoiceGrant(
    val callId: String,
    val token: String,
    val websocketUrl: String,
    val model: String,
    val expiresAt: String,
    val remainingSeconds: Int? = null,
) {
    companion object {
        fun from(json: JsonValue?): LiveVoiceGrant? {
            val callId = json?.get("callId")?.stringValue ?: return null
            val token = json["token"]?.stringValue ?: return null
            val url = json["websocketUrl"]?.stringValue ?: return null
            val model = json["model"]?.stringValue ?: return null
            val expires = json["expiresAt"]?.stringValue ?: return null
            return LiveVoiceGrant(callId, token, url, model, expires, json["remainingSeconds"]?.numberValue?.toInt())
        }
    }
}

/** This month's live voice availability and use for a team (`GET /teams/:teamId/voice-usage`). */
data class LiveVoiceUsage(
    val available: Boolean,
    val subscribed: Boolean,
    val usedSeconds: Int,
    val limitSeconds: Int?,
    val resetsAt: String?,
    val billingUrl: String?,
) {
    companion object {
        fun from(json: JsonValue?): LiveVoiceUsage? {
            val available = json?.get("available")?.boolValue ?: return null
            return LiveVoiceUsage(
                available = available,
                subscribed = json["subscribed"]?.boolValue ?: false,
                usedSeconds = json["usedSeconds"]?.numberValue?.toInt() ?: 0,
                limitSeconds = json["limitSeconds"]?.numberValue?.toInt(),
                resetsAt = json["resetsAt"]?.stringValue,
                billingUrl = json["billingUrl"]?.stringValue,
            )
        }
    }
}

/** A failure the live voice routes answered with, by its `error.code`. */
class LiveVoiceApiError(val code: String?, override val message: String, val status: Int) : Exception(message) {
    val isSubscriptionRequired get() = code == "subscription_required"
    val isMinutesExhausted get() = code == "voice_minutes_exhausted"
    val isCallTooLong get() = code == "voice_call_too_long"
    val isBotUnavailable get() = code == "bot_unavailable"
}

/** A tool call the Gemini Live model made (`ask_nuphos`). */
data class LiveVoiceFunctionCall(val id: String, val name: String, val args: Map<String, JsonValue>)

/** A tool response sent back to the model. */
data class LiveVoiceFunctionResponse(
    val id: String,
    val name: String,
    val response: Map<String, JsonValue>,
    val scheduling: String? = null,
    val willContinue: Boolean? = null,
)

/** The events one Gemini Live server frame carries, in order. */
sealed class LiveVoiceEvent {
    data object Ready : LiveVoiceEvent()
    class Audio(val pcm: ByteArray) : LiveVoiceEvent()
    data object Interrupted : LiveVoiceEvent()
    data class ToolCall(val calls: List<LiveVoiceFunctionCall>) : LiveVoiceEvent()
    data class ToolCancel(val ids: List<String>) : LiveVoiceEvent()
    data class Resumable(val handle: String) : LiveVoiceEvent()
    data object GoAway : LiveVoiceEvent()
    data class Usage(val totals: Map<String, Double>) : LiveVoiceEvent()
}

/** Pure protocol helpers for a Gemini Live call: 16 kHz PCM up, 24 kHz PCM down, as on iOS. */
object LiveVoiceProtocol {
    const val INPUT_SAMPLE_RATE = 16_000
    const val OUTPUT_SAMPLE_RATE = 24_000
    const val SPOKEN_CHAR_LIMIT = 1_800
    const val RENEW_LEAD_SECONDS = 20L

    /** The token's websocket URL with `access_token` added (OkHttp reads `wss:` as `https:`); null when it is no URL. */
    fun socketUrl(grant: LiveVoiceGrant): HttpUrl? {
        val url = runCatching { Request.Builder().url(grant.websocketUrl).build().url }.getOrNull() ?: return null
        return url.newBuilder().addQueryParameter("access_token", grant.token).build()
    }

    /** The first message on a connection; the token locks every field except the resumption handle. */
    fun setupMessage(model: String, resumptionHandle: String? = null): String {
        val resumption = if (resumptionHandle.isNullOrEmpty()) emptyMap() else mapOf("handle" to JsonValue.Str(resumptionHandle))
        return JsonValue.obj("setup" to JsonValue.obj(
            "model" to JsonValue.Str(model), "sessionResumption" to JsonValue.Obj(resumption))).compact
    }

    /** One chunk of 16-bit little-endian 16 kHz mono microphone audio. */
    fun audioMessage(pcm: ByteArray): String = JsonValue.obj("realtimeInput" to JsonValue.obj("audio" to JsonValue.obj(
        "data" to JsonValue.Str(Base64.getEncoder().encodeToString(pcm)),
        "mimeType" to JsonValue.Str("audio/pcm;rate=$INPUT_SAMPLE_RATE")))).compact

    /** Tool responses for `ask_nuphos` calls. */
    fun toolResponseMessage(responses: List<LiveVoiceFunctionResponse>): String = JsonValue.obj(
        "toolResponse" to JsonValue.obj("functionResponses" to JsonValue.Arr(responses.map { item ->
            val fields = mutableMapOf<String, JsonValue>(
                "id" to JsonValue.Str(item.id), "name" to JsonValue.Str(item.name), "response" to JsonValue.Obj(item.response))
            item.scheduling?.let { fields["scheduling"] = JsonValue.Str(it) }
            item.willContinue?.let { fields["willContinue"] = JsonValue.Bool(it) }
            JsonValue.Obj(fields)
        }))).compact

    /** Parses one server frame (text or binary JSON) into its events. */
    fun parseEvents(text: String): List<LiveVoiceEvent> {
        val message = JsonValue.parse(text)?.takeIf { it.objectValue != null } ?: return emptyList()
        val events = mutableListOf<LiveVoiceEvent>()
        if (message["setupComplete"] != null) events += LiveVoiceEvent.Ready
        message["serverContent"]?.let { content ->
            content["modelTurn"]?.get("parts")?.arrayValue.orEmpty().forEach { part ->
                val inline = part["inlineData"] ?: return@forEach
                val mime = inline["mimeType"]?.stringValue ?: return@forEach
                if (!mime.startsWith("audio/pcm")) return@forEach
                val data = inline["data"]?.stringValue ?: return@forEach
                val pcm = runCatching { Base64.getMimeDecoder().decode(data) }.getOrNull() ?: return@forEach
                if (pcm.isNotEmpty()) events += LiveVoiceEvent.Audio(pcm)
            }
            if (content["interrupted"]?.boolValue == true) events += LiveVoiceEvent.Interrupted
        }
        val calls = message["toolCall"]?.get("functionCalls")?.arrayValue.orEmpty().mapNotNull { entry ->
            val id = entry["id"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val name = entry["name"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            LiveVoiceFunctionCall(id, name, entry["args"]?.objectValue ?: emptyMap())
        }
        if (calls.isNotEmpty()) events += LiveVoiceEvent.ToolCall(calls)
        val cancelled = message["toolCallCancellation"]?.get("ids")?.arrayValue.orEmpty().mapNotNull { it.stringValue?.takeIf(String::isNotEmpty) }
        if (cancelled.isNotEmpty()) events += LiveVoiceEvent.ToolCancel(cancelled)
        message["sessionResumptionUpdate"]?.let { update ->
            val handle = update["newHandle"]?.stringValue
            if (update["resumable"]?.boolValue == true && !handle.isNullOrEmpty()) events += LiveVoiceEvent.Resumable(handle)
        }
        if (message["goAway"] != null) events += LiveVoiceEvent.GoAway
        message["usageMetadata"]?.objectValue?.let { usage ->
            val totals = usage.mapNotNull { (key, value) -> value.numberValue?.takeIf { it.isFinite() }?.let { key to it } }.toMap()
            if (totals.isNotEmpty()) events += LiveVoiceEvent.Usage(totals)
        }
        return events
    }

    /** The error a backend route answered with, as the typed [LiveVoiceApiError]. */
    fun error(code: String?, message: String?, status: Int) = LiveVoiceApiError(code, message ?: DEFAULT_ERROR, status)

    const val DEFAULT_ERROR = "The voice call couldn't be connected. Try again."

    private val codeBlock = Regex("```[\\s\\S]*?```")
    private val image = Regex("!\\[[^\\]]*]\\([^)]*\\)")
    private val linkTarget = Regex("]\\([^)]*\\)")
    private val separatorLine = Regex("^[\\s:|-]+$")
    private val linePrefix = Regex("^ *(?:[-*+>]|#+) ")
    private val marks = Regex("[*`|\\[\\]]")
    private val spaces = Regex("\\s+")

    /** Markdown as short plain text for the model to read aloud; code and long content stay in the chat. */
    fun spokenText(markdown: String, limit: Int = SPOKEN_CHAR_LIMIT): String {
        var text = markdown.replace(codeBlock, " (code in the chat) ").replace(image, "").replace(linkTarget, "")
        text = text.split("\n").mapNotNull { line ->
            if (line.contains("|") && separatorLine.matches(line)) null else line.replace(linePrefix, "")
        }.joinToString("\n")
        val plain = text.replace(marks, " ").replace(spaces, " ").trim()
        if (plain.length <= limit) return plain
        val cut = plain.take(limit)
        val end = listOf(". ", "? ", "! ", "。").mapNotNull { stop -> cut.lastIndexOf(stop).takeIf { it >= 0 }?.plus(1) }.maxOrNull()
        return if (end != null && end > limit / 2) cut.take(end) + " …" else "$cut …"
    }

    /** An ISO-8601 time, with or without fractional seconds. */
    fun parseInstant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()
}
