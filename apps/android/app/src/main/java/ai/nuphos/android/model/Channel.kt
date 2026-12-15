package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.ui.agent.ResetsIn
import kotlinx.serialization.Serializable
import java.time.Instant

/** An agent brought into a chat (`GET /agent/conversations/:id/agents`). */
@Serializable
data class ChannelAgent(val sessionId: String, val title: String = "", val ownerId: String? = null, val provider: String? = null,
    /** Its face, which every member of the chat reads, whoever owns the Bot. */
    val avatar: String? = null,
    /** The tint its face sits on; null for none. */
    val avatarBackground: String? = null,
    /** Whether it can reply now, as the server works it out. */
    val presence: BotPresence? = null) {
    companion object {
        /**
         * The strip above the composer while a chat's Bot has its computer offline, as on Desktop: the
         * Task's words in the Bot's own chat, and the Bot's name in a group chat.
         */
        fun offlineStrip(agents: List<ChannelAgent>, botId: String?): String? {
            val away = agents.firstOrNull { it.presence?.state == "offline" && it.presence.reason == "computer_offline" } ?: return null
            return if (away.sessionId == botId) Words(R.string.convtext_runtime_offline) else Words(R.string.chats_bot_computer_offline, away.title)
        }
    }
}

/** Whether a Bot can reply now (#3308): `online`, `busy`, or `offline` with a `reason`, and `resetsAt` for `usage_limit`. */
@Serializable
data class BotPresence(val state: String, val reason: String? = null, val resetsAt: String? = null) {
    /** The colour of its dot: green can reply, amber needs a person or a wait, red cannot run, as in the runtime menu. */
    enum class Tone { Ready, Waiting, Down }

    /** What a chat's member list shows beside the Bot, in Desktop's words. */
    val tag: Pair<Tone, String> get() = when {
        state == "online" -> Tone.Ready to Words(R.string.chats_presence_online)
        state == "busy" -> Tone.Ready to Words(R.string.chats_presence_busy)
        reason == "computer_offline" -> Tone.Down to Words(R.string.chats_presence_offline)
        reason == "sign_in_required" -> Tone.Waiting to Words(R.string.chats_presence_sign_in)
        reason == "usage_limit" -> Tone.Waiting to Words(R.string.chats_presence_usage)
        else -> Tone.Down to Words(R.string.chats_presence_unavailable)
    }

    /** Who is looking: the Bot's owner fixes it; anyone else is told to ask its owner, by name when known. */
    data class Viewer(val owner: Boolean, val ownerName: String? = null)

    /** Why it cannot reply and what to do next, in Desktop's words (#6838); null while it can. */
    fun note(viewer: Viewer, now: Instant = Instant.now()): String? {
        if (state != "offline") return null
        val why = when (reason) {
            "computer_offline" -> R.string.chats_presence_why_computer
            "sign_in_required" -> R.string.chats_presence_why_sign_in
            "usage_limit" -> R.string.chats_presence_why_usage
            "runtime_deleted" -> R.string.chats_presence_why_deleted
            "runtime_disabled" -> R.string.chats_presence_why_disabled
            "owner_removed" -> R.string.chats_presence_why_owner_left
            else -> return null
        }
        return Words(R.string.chats_presence_note, Words(why), nextStep(viewer, now))
    }

    private fun nextStep(viewer: Viewer, now: Instant): String {
        val owner = viewer.ownerName
        return when {
            reason == "owner_removed" -> Words(R.string.chats_presence_next_new_owner)
            reason == "usage_limit" -> ResetsIn.of(resetsAt, now)?.let { Words(R.string.chats_presence_next_usage_in, it.duration()) }
                ?: Words(R.string.chats_presence_next_usage)
            viewer.owner -> Words(when (reason) {
                "computer_offline" -> R.string.chats_presence_next_wake
                "sign_in_required" -> R.string.chats_presence_next_sign_in
                else -> R.string.chats_presence_next_switch
            })
            owner == null -> Words(R.string.chats_presence_next_ask_owner)
            reason == "computer_offline" -> Words(R.string.chats_presence_next_ask_reconnect, owner)
            reason == "sign_in_required" -> Words(R.string.chats_presence_next_ask_sign_in, owner)
            else -> Words(R.string.chats_presence_next_ask_switch, owner)
        }
    }
}

@Serializable
data class ChannelAgentsEnvelope(val agents: List<ChannelAgent> = emptyList())

/** The post a reply answers, as the server quoted it when the reply was sent. Its `id` may since be gone. */
data class ChannelReply(val id: String?, val authorName: String, val text: String)

/**
 * One post in a chat, read from the stored message as Desktop and iOS read it:
 * who sent it, its words and its files. The chat's transcript is written by the
 * server, so its sender metadata is the post's author.
 */
data class ChannelPost(
    val id: String,
    /** A person's id, or an agent's session. Consecutive posts from one sender form a run. */
    val senderId: String,
    val isAgent: Boolean,
    val name: String,
    val avatarURL: String? = null,
    val text: String,
    /** A person's uploads. */
    val uploads: List<TransferUpload> = emptyList(),
    /** An agent's pushed files, as their transfer groups. */
    val downloads: List<String> = emptyList(),
    val sentAt: Instant?,
    /** Shown at once, before the chat returns it. */
    val sending: Boolean = false,
    /** The post this one replies to. */
    val replyTo: ChannelReply? = null,
    val runtime: String? = null,
    /** A record Nuphos left in the chat (an answer to a question, a new owner): a muted line, not a post. */
    val isRecord: Boolean = false,
    /** The question card a person answered from the Inbox with this post (`answeredIn: "inbox"`), as on iOS. */
    val inboxRequest: String? = null,
    /** The emoji people and agents reacted with, grouped by emoji in the order they were first used. */
    val reactions: List<MessageReaction> = emptyList(),
    /** The Nuphos objects it names, as cards under its words (#6602). */
    val refs: List<EntityRef> = emptyList(),
) {
    fun isMine(viewerId: String?): Boolean = !isAgent && viewerId != null && senderId == viewerId

    /** What a reply to this post quotes until the chat stores its own snapshot. */
    fun asReply(): ChannelReply = ChannelReply(id, name, text.trim().take(200).ifEmpty { Words(R.string.convtext_file) })
    val groups: List<String> get() = uploads.map { it.groupId } + downloads

    companion object {
        /** The senders of the records Nuphos leaves in a chat, as on Desktop and iOS. */
        private val RECORDS = setOf("nuphos:decision", "nuphos:chat")

        /** Null for a message without a sender, with nothing to show, or a system notice that is not a record. */
        fun from(message: ChatMessage): ChannelPost? {
            val metadata = message.metadata ?: return null
            val sender = metadata["sender"] ?: return null
            val type = sender["type"]?.stringValue ?: return null
            val record = type == "system" && sender["id"]?.stringValue in RECORDS
            if (type != "user" && type != "agent" && !record) return null
            val senderId = sender["id"]?.stringValue
                ?.takeIf { it.isNotEmpty() } ?: return null
            val name = sender["displayName"]?.stringValue?.takeIf { it.isNotBlank() } ?: return null
            val display = TransferUpload.display(message.parts)
            val attached = message.parts.mapNotNull { part ->
                (part as? ChatPart.Other)?.value?.takeIf { it["type"]?.stringValue == "transfer-download" }
                    ?.get("groupId")?.stringValue?.takeIf { it.isNotEmpty() }
            }
            // Only standalone Bot citations are file groups. Resolve them like posted attachments:
            // the channel endpoint checks that the group was shared here, and Coil cannot read it.
            val parts = if (type == "agent") ReplyFiles.segments(display.text) else emptyList()
            val cited = parts.filterIsInstance<ReplyFiles.Segment.Files>().map { it.groupId }
            val downloads = (attached + cited).distinct()
            val text = if (cited.isEmpty()) display.text.trim()
                else parts.filterIsInstance<ReplyFiles.Segment.Text>().joinToString("\n\n") { it.text.trim() }
            val refs = message.parts.mapNotNull { (it as? ChatPart.Other)?.value?.let(EntityRef::from) }.distinct()
            if (text.isEmpty() && display.uploads.isEmpty() && downloads.isEmpty() && refs.isEmpty()) return null
            val sentAt = metadata["sentAt"]?.stringValue?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: message.createdAt
            val reply = metadata["replyTo"]
            val replyTo = reply?.get("authorName")?.stringValue?.takeIf { it.isNotEmpty() }?.let { author ->
                reply["text"]?.stringValue?.takeIf { it.isNotEmpty() }?.let { ChannelReply(reply["id"]?.stringValue, author, it) }
            }
            return ChannelPost(message.id, senderId, type == "agent", name,
                SenderAvatar.trusted(sender["avatarURL"]?.stringValue), text, display.uploads, downloads, sentAt, replyTo = replyTo, runtime = sender["agentRuntime"]?.stringValue,
                isRecord = record,
                inboxRequest = metadata["requestId"]?.stringValue?.takeIf { metadata["answeredIn"]?.stringValue == "inbox" && it.isNotEmpty() },
                reactions = message.reactions, refs = refs)
        }

        /** The posts still on their way: the chat has not returned them yet. */
        fun stillSending(stored: List<ChannelPost>, sending: List<ChannelPost>): List<ChannelPost> {
            val ids = stored.map { it.id }.toSet()
            return sending.filter { it.id !in ids }
        }

        /** The longest pause, in seconds, between two of one sender's posts in the same run. */
        const val RUN_SECONDS = 5 * 60L

        private fun paused(before: Instant?, at: Instant?) = before != null && at != null && at.epochSecond - before.epochSecond > RUN_SECONDS

        /** Posts, the loop guard's lines and the typing bubble, in the order they happened. */
        fun items(posts: List<ChannelPost>, events: List<AgentConversationDetail.TimelineEvent>,
                  typing: List<ChannelAgent>, questions: List<BotQuestion> = emptyList(),
                  cards: List<Pair<Instant, ToolCard>> = emptyList()): List<ChannelItem> {
            data class Timed(val at: Instant, val order: Int, val item: ChannelItem)
            val rows = mutableListOf<Timed>()
            var previous: Instant? = null
            posts.forEachIndexed { index, post ->
                // A post on its way is the newest, whatever the clocks say.
                val at = if (post.sending) Instant.MAX else post.sentAt ?: Instant.MIN
                // A post after a pause gets a centered time and starts a new run. A post on its way
                // shows its time at once, so the chat returning it adds no row above it.
                val timed = ChatTime.showsTimestamp(post.sentAt, previous)
                if (timed) post.sentAt?.let { rows += Timed(at, rows.size, ChannelItem.Time("time.${post.id}", it)) }
                previous = post.sentAt ?: previous
                if (post.isRecord) {
                    rows += Timed(at, rows.size, ChannelItem.Record("record.${post.id}", post.text))
                    return@forEachIndexed
                }
                // One sender's posts at most 5 minutes apart share a run; a longer pause starts the next one.
                val before = posts.getOrNull(index - 1)
                val first = timed || before == null || before.senderId != post.senderId || paused(before.sentAt, post.sentAt)
                rows += Timed(at, rows.size, ChannelItem.Post(post, first))
                // "Answered in Inbox" goes under the last post of one card's answers, as on Desktop and iOS.
                post.inboxRequest?.let { request ->
                    if (posts.getOrNull(index + 1)?.inboxRequest != request) rows += Timed(at, rows.size, ChannelItem.AnsweredInInbox(post))
                }
            }
            events.forEach { event ->
                val key = "paused.${event.at.toEpochMilli()}"
                if (event.kind == "agents_paused") rows += Timed(event.at, rows.size, ChannelItem.Paused(key, event.text))
            }
            // A question sits where it was asked, as on Desktop.
            questions.forEach { question ->
                val at = question.request.askedAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: Instant.MIN
                rows += Timed(at, rows.size, ChannelItem.Question(question))
            }
            cards.forEach { (at, card) -> rows += Timed(at, rows.size, ChannelItem.Card(card)) }
            val sorted = rows.sortedWith(compareBy<Timed>({ it.at }, { it.order })).map { it.item }
            return if (typing.isEmpty()) sorted else sorted + ChannelItem.Typing(typing)
        }
    }
}

/** What a chat's transcript shows. */
sealed class ChannelItem {
    abstract val key: String
    /** `first` starts a run: it carries the avatar and the name. */
    data class Post(val post: ChannelPost, val first: Boolean) : ChannelItem() { override val key get() = "post.${post.id}" }
    /** A centered time above a post that follows a pause. */
    data class Time(override val key: String, val at: Instant) : ChannelItem()
    /** A line from the chat itself: its loop guard paused agents. */
    data class Paused(override val key: String, val text: String) : ChannelItem()
    /** "Answered in Inbox", under the last post of a person's answers to one question card. */
    data class AnsweredInInbox(val post: ChannelPost) : ChannelItem() { override val key get() = "answered.${post.id}" }
    /** A record Nuphos left in the chat: an answer to a question, or a new owner. */
    data class Record(override val key: String, val text: String) : ChannelItem()
    /** Agents in a turn right now. */
    data class Typing(val agents: List<ChannelAgent>) : ChannelItem() { override val key get() = "typing" }
    /** In a Bot's chat: a question the Bot or an agent under it waits on. */
    data class Question(val question: BotQuestion) : ChannelItem() { override val key get() = "question.${question.id}" }
    /** In a Bot's chat: an artifact or chart the Bot made in its own conversation, for a viewer who may open it. */
    data class Card(val card: ToolCard) : ChannelItem() { override val key get() = "card.${card.id}" }
}
