package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CancellationException

/** Someone who reacted: a person (`user`) or an agent, by id, with the name the server gave. */
data class Reactor(val type: String, val id: String, val name: String) {
    fun isSame(other: Reactor) = type == other.type && id == other.id

    companion object {
        fun from(json: JsonValue): Reactor? {
            val type = json["type"]?.stringValue?.takeIf { it == "user" || it == "agent" } ?: return null
            val id = json["id"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return null
            return Reactor(type, id, json["name"]?.stringValue.orEmpty())
        }
    }
}

/**
 * One emoji on a message and everyone who reacted with it, in the order they did. A reaction is
 * only shown: it is not a message, answers no question card, approves nothing, and is apart from
 * the 👍/👎 rating (`feedback`).
 */
data class MessageReaction(val emoji: String, val by: List<Reactor>) {
    fun reactedBy(viewer: Reactor) = by.any { it.isSame(viewer) }

    /** "Ann and You reacted with 👍", as Desktop's tooltip and the chip's accessibility label read. */
    fun label(viewer: Reactor?): String {
        val names = by.map { if (viewer != null && it.isSame(viewer)) Words(R.string.reactions_you) else it.name }
        val joined = when (names.size) {
            0, 1 -> names.joinToString("")
            2 -> Words(R.string.reactions_names_two, names[0], names[1])
            else -> Words.plural(R.plurals.reactions_names_more, names.size - 2, names[0], names[1], names.size - 2)
        }
        return Words(R.string.reactions_by, joined, emoji)
    }

    val json: JsonValue
        get() = JsonValue.obj("emoji" to JsonValue.Str(emoji), "by" to JsonValue.Arr(by.map {
            JsonValue.obj("type" to JsonValue.Str(it.type), "id" to JsonValue.Str(it.id), "name" to JsonValue.Str(it.name))
        }))

    companion object {
        /** The server's `reactions`, grouped by emoji in first-seen order; groups that don't read are left out. */
        fun list(json: JsonValue?): List<MessageReaction> = json?.arrayValue.orEmpty().mapNotNull { group ->
            val emoji = group["emoji"]?.stringValue?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val by = group["by"]?.arrayValue.orEmpty().mapNotNull(Reactor::from)
            if (by.isEmpty()) null else MessageReaction(emoji, by)
        }

        /** The reactions with the viewer's own added or removed, in the order the server keeps them. */
        fun with(reactions: List<MessageReaction>, emoji: String, viewer: Reactor, add: Boolean): List<MessageReaction> {
            val next = reactions.map { group ->
                if (group.emoji != emoji) group
                else group.copy(by = group.by.filterNot { it.isSame(viewer) } + if (add) listOf(viewer) else emptyList())
            }.filter { it.by.isNotEmpty() }
            return if (add && next.none { it.emoji == emoji }) next + MessageReaction(emoji, listOf(viewer)) else next
        }
    }
}

/**
 * What the viewer just did to a conversation's reactions, shown at once and until the server's
 * copy of the message holds it, as Desktop's reaction store. A save that fails takes it back.
 */
class ReactionDrafts {
    private data class Pending(val base: List<MessageReaction>, val value: List<MessageReaction>, val inFlight: Int)

    private val pending = mutableStateMapOf<String, Pending>()

    /** A message's reactions: the server's, or the viewer's change while the server catches up. */
    fun shown(messageId: String, server: List<MessageReaction>): List<MessageReaction> {
        val mine = pending[messageId] ?: return server
        // A newer copy from the server already holds the change, unless it was read before the save.
        if (mine.base != server && mine.inFlight == 0) return server
        return mine.value
    }

    /** Adds or removes the viewer's [emoji] and saves it with [save]; false when saving failed and it was taken back. */
    suspend fun set(messageId: String, server: List<MessageReaction>, emoji: String, viewer: Reactor, add: Boolean,
                    save: suspend () -> Unit): Boolean {
        val before = pending[messageId]
        val value = MessageReaction.with(shown(messageId, server), emoji, viewer, add)
        pending[messageId] = Pending(server, value, (before?.inFlight ?: 0) + 1)
        val saved = try {
            save()
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
        val now = pending[messageId]
        if (!saved) {
            if (before != null) pending[messageId] = before.copy(inFlight = maxOf(0, (now?.inFlight ?: 1) - 1)) else pending.remove(messageId)
        } else if (now != null) {
            pending[messageId] = now.copy(inFlight = maxOf(0, now.inFlight - 1))
        }
        return saved
    }
}

/** The emoji the viewer reacted with lately, newest first, kept on this device; Desktop's defaults until then. */
object RecentReactions {
    const val MAX = 8
    val DEFAULT = listOf("👍", "❤️", "😂", "🎉", "👀", "✅")

    fun read(saved: String?): List<String> =
        saved?.split('\n')?.filter { it.isNotEmpty() }?.take(MAX)?.takeIf { it.isNotEmpty() } ?: DEFAULT

    fun remember(saved: String?, emoji: String): String =
        (listOf(emoji) + read(saved).filter { it != emoji }).take(MAX).joinToString("\n")
}
