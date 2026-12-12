package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * A live Nuphos object a post names (#6602): a to-do, Trigger, Inbox card, or Bot or Task.
 * A post carries one as an `entity-ref` part, shown under it, or links one mid-sentence as
 * `[title](nuphos://<kind>/<id>)`, shown as a chip.
 */
data class EntityRef(val kind: Kind, val id: String) {
    enum class Kind { todo, trigger, decision, thread }

    /** The link that opens it, as a chip's does. */
    val url: String get() = "nuphos://${kind.name}/$id"

    companion object {
        // An ObjectId, UUID or tool call id, as long as resolve takes; any other link stays a link.
        private val ID = Regex("[A-Za-z0-9_-]{1,100}")
        private val LINK = Regex("""\[([^\]\n]*)\]\(nuphos://(todo|trigger|decision|thread)/([A-Za-z0-9_-]{1,100})\)""")

        private fun kind(raw: String?) = Kind.entries.firstOrNull { it.name == raw }

        /** An `entity-ref` part. */
        fun from(part: JsonValue): EntityRef? {
            if (part["type"]?.stringValue != "entity-ref") return null
            val kind = kind(part["kind"]?.stringValue) ?: return null
            return part["id"]?.stringValue?.let { EntityRef(kind, it) }
        }

        /** The object a chip link names. */
        fun from(url: String): EntityRef? {
            val rest = url.removePrefix("nuphos://").takeIf { it != url } ?: return null
            val kind = kind(rest.substringBefore('/', "")) ?: return null
            return rest.substringAfter('/').takeIf { ID.matches(it) }?.let { EntityRef(kind, it) }
        }

        /** The objects [text] links to, each once. */
        fun linked(text: String): List<EntityRef> = links(text).keys.toList()

        /** Each object [text] links to, with the words of its first link. */
        fun links(text: String): Map<EntityRef, String> {
            val links = LinkedHashMap<EntityRef, String>()
            if ("nuphos://" in text) for (match in LINK.findAll(text)) {
                val (words, kind, id) = match.destructured
                links.putIfAbsent(EntityRef(kind(kind)!!, id), words)
            }
            return links
        }
    }
}

/**
 * What an object is now, for the viewer. Missing and forbidden read the same, so a ref
 * says nothing about what the viewer may not see.
 */
data class ResolvedEntity(
    val ref: EntityRef,
    val accessible: Boolean,
    val title: String = "",
    val status: String = "",
    /** A to-do's alarm while it is open, and when it was done. */
    val dueAt: Instant? = null,
    val doneAt: Instant? = null,
    /** A Trigger's schedule in words. */
    val scheduleLabel: String? = null,
    /** A Bot rather than a Task, and the runtime a Task runs on. */
    val bot: Boolean = false,
    val agentRuntime: String? = null,
    /** The conversation it opens in, or belongs to. */
    val sessionId: String? = null,
) {
    /** A Trigger opens in its Bot's details; one with no Bot has nowhere to open. */
    val opens: Boolean get() = accessible && (ref.kind != EntityRef.Kind.trigger || sessionId != null)
    val done: Boolean get() = ref.kind == EntityRef.Kind.todo && status == "done"

    enum class Tone { Quiet, Attention, Success, Warning }

    /** A card's second line: the object's kind, then what it is now and in which tone. */
    data class Line(val kind: String, val state: String? = null, val tone: Tone = Tone.Quiet, val struck: Boolean = false)

    fun line(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): Line {
        val kind = Words(when (ref.kind) {
            EntityRef.Kind.todo -> R.string.entity_todo
            EntityRef.Kind.trigger -> R.string.entity_schedule
            EntityRef.Kind.decision -> R.string.entity_inbox
            EntityRef.Kind.thread -> if (bot) R.string.entity_bot else R.string.entity_task
        })
        fun day(at: Instant) = DateTimeFormatter.ofPattern("MMM d", locale).format(at.atZone(zone))
        return when (ref.kind) {
            EntityRef.Kind.todo -> when {
                status == "done" -> Line(kind, listOfNotNull(Words(R.string.entity_done), doneAt?.let(::day)).joinToString(" · "), Tone.Success)
                dueAt == null -> Line(kind)
                dueAt < now -> Line(kind, "${Words(R.string.entity_overdue)} · ${day(dueAt)}", Tone.Attention)
                else -> Line(kind, due(dueAt, now, zone, locale))
            }
            EntityRef.Kind.trigger -> {
                val word = Words(when (status) {
                    "active" -> R.string.entity_active
                    "paused" -> R.string.entity_paused
                    else -> R.string.entity_ended
                })
                Line(kind, listOfNotNull(scheduleLabel, word).joinToString(" · "), if (status == "paused") Tone.Warning else Tone.Quiet)
            }
            EntityRef.Kind.decision -> when (status) {
                "pending" -> Line(kind, Words(R.string.entity_needs_reply), Tone.Attention)
                "answered" -> Line(kind, Words(R.string.entity_answered), Tone.Success)
                "snoozed" -> Line(kind, Words(R.string.entity_snoozed))
                else -> Line(kind, Words(R.string.entity_withdrawn), struck = true)
            }
            EntityRef.Kind.thread -> when (status) {
                "running" -> Line(kind, Words(R.string.entity_running), Tone.Success)
                "waiting" -> Line(kind, Words(R.string.entity_waiting), Tone.Attention)
                "archived" -> Line(kind, Words(R.string.entity_archived))
                // A Task at rest is done; a Bot at rest is simply there.
                else -> Line(kind, if (bot) null else Words(R.string.entity_done))
            }
        }
    }

    companion object {
        fun unavailable(ref: EntityRef) = ResolvedEntity(ref, accessible = false)

        /** One row of what resolve answers; null for a kind this app does not know. */
        fun from(json: JsonValue): ResolvedEntity? {
            val kind = EntityRef.Kind.entries.firstOrNull { it.name == json["kind"]?.stringValue } ?: return null
            val ref = EntityRef(kind, json["id"]?.stringValue ?: return null)
            fun instant(key: String) = json[key]?.stringValue?.let { runCatching { Instant.parse(it) }.getOrNull() }
            return ResolvedEntity(ref, json["accessible"]?.boolValue == true,
                title = json["title"]?.stringValue.orEmpty(), status = json["status"]?.stringValue.orEmpty(),
                dueAt = instant("dueAt"), doneAt = instant("doneAt"), scheduleLabel = json["scheduleLabel"]?.stringValue,
                bot = json["bot"]?.boolValue == true, agentRuntime = json["agentRuntime"]?.stringValue,
                sessionId = json["target"]?.get("sessionId")?.stringValue)
        }

        /** "Due today, 5:00 PM", the weekday within a week ("Fri, 10:00 AM"), otherwise the date. */
        private fun due(at: Instant, now: Instant, zone: ZoneId, locale: Locale): String {
            val days = ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), at.atZone(zone).toLocalDate())
            val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(at.atZone(zone))
            return when {
                days == 0L -> Words(R.string.entity_due_today, time)
                days < 7 -> "${DateTimeFormatter.ofPattern("EEE", locale).format(at.atZone(zone))}, $time"
                else -> DateTimeFormatter.ofPattern("MMM d", locale).format(at.atZone(zone))
            }
        }
    }
}
