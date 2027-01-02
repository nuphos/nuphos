package ai.nuphos.android.vault

import ai.nuphos.android.vault.TeamEnvelope.Place
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.util.UUID

/**
 * The text of a conversation in an end-to-end encrypted team (nuphos/nuphos#7149), sealed and opened in
 * the JSON the API carries, as Desktop does (`apps/desktop/electron/vault/conversation.ts`). A value is
 * bound to its team and conversation. One that cannot open reads as [unreadable] says, never as ciphertext.
 */
class TeamText(
    private val teamId: String,
    private val keys: Map<Int, ByteArray>,
    private val unreadable: (Why) -> String,
) {
    /** Why a value does not open: this phone has no key of its version, or it was sealed for another place. */
    enum class Why { NoKey, Elsewhere }

    private class NoKey : Exception()

    private fun place(sessionId: String, key: String?) =
        if (key == "title") Place(teamId, "title", sessionId, "title") else Place(teamId, "message", sessionId, "text")

    fun seal(text: String, sessionId: String, key: String? = null): String = seal(text, place(sessionId, key))

    private fun seal(text: String, at: Place): String {
        val (version, teamKey) = keys.maxBy { it.key }
        return TeamEnvelope.seal(teamKey, version, at, text)
    }

    /**
     * Settings for one of a computer's agents, as the one call only that computer opens, once
     * (`apps/desktop/electron/vault/device-settings.ts`).
     */
    fun sealSettings(value: JsonObject, deviceId: String, request: String, agent: String): String {
        val call = buildJsonObject {
            put("id", UUID.randomUUID().toString())
            put("sentAt", System.currentTimeMillis())
            put("device", deviceId)
            put("tool", request)
            put("args", buildJsonObject { put("agent", agent); put("value", value) })
        }
        return seal(call.toString(), Place(teamId, "message", deviceId, "call"))
    }

    fun sealName(name: String): String = NAMED + seal(name, NAME)

    /** A message as a turn or a transcript sends it: what the server reads of it, with the words of its parts sealed. */
    fun sealMessage(message: JsonElement, sessionId: String): JsonElement {
        val parts = (message as? JsonObject)?.get("parts") as? JsonArray ?: return message
        val sealed = only(MESSAGE, message).toMutableMap()
        (message["metadata"] as? JsonObject)?.let { metadata ->
            val mentions = (metadata["mentions"] as? JsonArray)?.map { only(setOf("id"), it) }
            sealed["metadata"] = JsonObject(
                only(setOf("turnOrigin", "turnKind"), metadata) + (mentions?.let { mapOf("mentions" to JsonArray(it)) }.orEmpty()),
            )
        }
        sealed["parts"] = JsonArray(parts.mapNotNull { part ->
            val type = (part as? JsonObject)?.string("type")
            // Which sources and memories a reply drew on is the server's to say.
            if (type == null) part
            else if (type.startsWith("source-") || type == "memory-provenance") null
            else sealPart(part, type, sessionId)
        })
        return JsonObject(sealed)
    }

    private fun only(fields: Set<String>, value: JsonElement) = JsonObject((value as? JsonObject).orEmpty().filterKeys { it in fields })

    private fun sealPart(sent: JsonObject, type: String, sessionId: String): JsonObject {
        val isTool = type.startsWith("tool-") || type == "dynamic-tool"
        val fields = PARTS[if (isTool) "tool" else type] ?: setOf("type")
        return JsonObject(only(fields, sent).mapValues { (key, value) ->
            when (key) {
                "input" -> sealInput(value, sessionId)
                "text", "message", "path" -> sealWords(value, sessionId)
                "output", "errorText" -> sealAnswer(value, sessionId)
                "approval" -> only(APPROVAL, value)
                "data" -> JsonObject(only(STEER, value).mapValues { (k, one) -> if (k == "text") sealWords(one, sessionId) else one })
                else -> value
            }
        })
    }

    private fun sealWords(value: JsonElement, sessionId: String) =
        if (value is JsonPrimitive && value.isString) JsonPrimitive(seal(value.content, sessionId)) else value

    /** What a tool answered with every text in it sealed; its shape, numbers and flags stay. */
    private fun sealAnswer(value: JsonElement, sessionId: String, key: String? = null): JsonElement = when (value) {
        is JsonObject ->
            if (value.keys.all(FIELD::matches)) JsonObject(value.mapValues { (k, one) -> sealAnswer(one, sessionId, k) })
            else JsonPrimitive(seal(value.toString(), sessionId, key))
        is JsonArray -> JsonArray(value.map { sealAnswer(it, sessionId) })
        is JsonPrimitive ->
            if (!value.isString || value.content.isEmpty() || "$key:${value.content}" in SHAPE) value
            else JsonPrimitive(seal(value.content, sessionId, key))
    }

    /** What a tool was given, sealed as its answer is; the ids and names the server needs stay. */
    private fun sealInput(value: JsonElement, sessionId: String): JsonElement {
        val sealed = sealAnswer(value, sessionId)
        if (value !is JsonObject || sealed !is JsonObject) return sealed
        val call = WRAPPED.firstOrNull { it.first() in value }.orEmpty()
        return JsonObject(sealed.mapValues { (key, one) ->
            val given = value.getValue(key)
            when {
                key == call.firstOrNull() -> sealInput(given, sessionId)
                (key in TARGETS || key in call) && value.string(key)?.let(FIELD::matches) == true -> given
                else -> one
            }
        })
    }

    /**
     * Every sealed string in [value] opened; a list's rows open as the conversation each one names. Without
     * a conversation only titles and names open, and the rest stays as it is.
     */
    fun open(value: JsonElement, sessionId: String?): JsonElement {
        if (sessionId == null || value !is JsonObject) return openAll(value, sessionId)
        return JsonObject(value.mapValues { (key, one) ->
            if (key in ROWS && one is JsonArray) JsonArray(one.map { openAll(it, (it as? JsonObject)?.string("sessionId") ?: sessionId) })
            else openAll(one, sessionId, key)
        })
    }

    private fun openAll(value: JsonElement, sessionId: String?, key: String? = null): JsonElement = when (value) {
        is JsonObject -> JsonObject(value.mapValues { (k, one) -> openAll(one, sessionId, k) })
        is JsonArray -> JsonArray(value.map { openAll(it, sessionId) })
        is JsonPrimitive ->
            if (value.isString && MARK in value.content) JsonPrimitive(openRuns(value.content, sessionId, key)) else value
    }

    private fun openRuns(text: String, sessionId: String?, key: String?) = replaceRuns(text) { run, chatId, whole ->
        val id = chatId ?: sessionId
        if (id == null || (sessionId == null && id != NAME)) return@replaceRuns null
        val opened = try {
            val at = place(id, if (chatId == null) key else null)
            unmarked(run.joinToString("") { one -> TeamEnvelope.open({ keys[it] ?: throw NoKey() }, at, one) })
        } catch (_: NoKey) { UNREADABLE + unreadable(Why.NoKey) }
        catch (_: Exception) { UNREADABLE + unreadable(Why.Elsewhere) }
        // A chat's post inside other text is fenced there, in a JSON string, so its words can leave neither.
        if (chatId == null || whole) opened else JsonPrimitive(opened.replace("<", "&lt;")).toString().drop(1).dropLast(1)
    }

    companion object {
        private const val MARK = "e2e1."
        private const val NAME = "name"

        /**
         * Starts a title or a Bot's name. They are sealed for one place, not for their conversation, so one
         * opens wherever it is quoted: a list, a card, a mention.
         */
        const val NAMED = "sealed-for:$NAME:"

        /** Starts a text that stands for one that did not open. Invisible, and never sent anywhere. */
        const val UNREADABLE = "\u2063\u2063"

        /** [text] as it came, without [UNREADABLE]: only what this phone could not open starts with it. */
        fun unmarked(text: String) = text.replace(UNREADABLE, "")

        /** What of a message leaves, besides its parts: the server keeps the rest itself. */
        private val MESSAGE = setOf("id", "role", "turnOrigin", "turnKind")

        /** What of a part leaves, by its type. Of one that is not here only the type leaves, which the server refuses. */
        private val PARTS = mapOf(
            "text" to setOf("type", "text", "messageId", "phase"),
            "reasoning" to setOf("type", "text", "startedAt", "completedAt"),
            "step-start" to setOf("type"),
            "turn-interrupted" to setOf("type", "id", "reason", "cause", "createdAt", "message"),
            "local-file" to setOf("type", "path"),
            "memory-ingest" to setOf("type", "id", "sessionId", "kind", "createdAt", "text"),
            "data-steering" to setOf("type", "data"),
            "tool" to setOf(
                "type", "toolCallId", "toolName", "state", "startedAt", "completedAt", "parentToolUseId", "subagent",
                "input", "output", "errorText", "approval",
            ),
        )
        private val APPROVAL = setOf("id", "signature", "approved", "source")
        private val STEER = setOf("id", "text", "upload")

        /** What a tool's answer says about its shape rather than in words. */
        private val SHAPE = setOf("type:text", "type:content", "type:diff", "ai.nuphos/toolPresentation:runtime")

        /** A field's name. Anything else as a key is text, such as a question an answer is kept under. */
        private val FIELD = Regex("(ai\\.nuphos/)?[A-Za-z0-9_$-]{1,64}")

        /** The chat or Task a call is about, which the server checks the call against. */
        private val TARGETS = setOf("channelId", "threadId")

        /** How Codex and Antigravity name the MCP tool a call runs, around its arguments. */
        private val WRAPPED = listOf(listOf("arguments", "server", "tool"), listOf("Arguments", "ServerName", "ToolName"))

        /** Lists whose rows are conversations. */
        private val ROWS = setOf("conversations", "parents", "children", "agents", "chats")

        // Envelopes come back to back, as a computer streams a reply, and anywhere in a string. A chat's
        // post in another conversation follows the chat it is sealed for. Matched one envelope at a time:
        // a long reply is thousands of them, and one pattern for the run would recurse as deep.
        private val START = Regex("(?:sealed-for:([A-Za-z0-9_-]+):|(?<![A-Za-z0-9_-]))(?=e2e1\\.)")
        private val ONE = Regex("e2e1\\.([1-9][0-9]{0,3})\\.[A-Za-z0-9_-]{59,}?(?=e2e1\\.|(?![A-Za-z0-9_-]))")

        private fun replaceRuns(text: String, open: (run: List<String>, chatId: String?, whole: Boolean) -> String?): String {
            val out = StringBuilder()
            var at = 0
            while (true) {
                val start = START.find(text, at) ?: break
                val from = start.range.first + start.value.length
                var end = from
                val run = buildList {
                    while (true) {
                        val one = ONE.matchAt(text, end) ?: break
                        add(one.value)
                        end += one.value.length
                    }
                }
                out.append(text, at, start.range.first)
                if (run.isEmpty()) {
                    end = from + MARK.length
                    out.append(text, start.range.first, end)
                } else out.append(
                    open(run, start.groups[1]?.value, start.range.first == 0 && end == text.length)
                        ?: text.substring(start.range.first, end),
                )
                at = end
            }
            return out.append(text, at, text.length).toString()
        }

        /** The key versions [text] was sealed under; none when nothing in it is sealed. */
        fun versions(text: String): Set<Int> =
            if (MARK !in text) emptySet() else ONE.findAll(text).mapTo(mutableSetOf()) { it.groupValues[1].toInt() }
    }
}

private fun JsonObject.string(key: String): String? =
    (get(key) as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.contentOrNull
