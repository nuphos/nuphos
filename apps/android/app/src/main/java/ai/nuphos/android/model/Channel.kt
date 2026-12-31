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
    val presence: BotPresence? = null,
    /** Only that it is in a turn and which chat the turn answers, for members who cannot read the Bot's own Task. */
    val runtimeState: JsonValue? = null) {
    companion object {
        /**
         * The strip above the composer while a Bot's own chat has its computer offline, in the Task's words,
         * as on Desktop, or its agent not available on a connected one, in the backend's words. A group chat says nothing: its members show whether each Bot can reply, and only
         * a Bot's owner can bring it back.
         */
        fun offlineStrip(agents: List<ChannelAgent>, botId: String?): String? {
            val presence = agents.firstOrNull { it.sessionId == botId }?.presence?.takeIf { it.state == "offline" }
            return when (presence?.reason) {
                "computer_offline" -> Words(R.string.convtext_runtime_offline)
                "agent_unavailable" -> presence.note()
                else -> null
            }
        }
    }
}

/**
 * Whether a Bot can reply now (#3308): `online`, `busy`, or `offline` with a `reason`, and `resetsAt` for `usage_limit`.
 * An offline Bot also carries the backend's `message`, in the request's language (#7214).
 */
@Serializable
data class BotPresence(val state: String, val reason: String? = null, val resetsAt: String? = null, val message: String? = null) {
    /** The colour of its dot: green can reply, amber needs a person, red cannot run or is out of usage, as in the runtime menu. */
    enum class Tone { Ready, Waiting, Down }

    /** What a chat's member list shows beside the Bot, in Desktop's words. */
    val tag: Pair<Tone, String> get() = when {
        state == "online" -> Tone.Ready to Words(R.string.chats_presence_online)
        state == "busy" -> Tone.Ready to Words(R.string.chats_presence_busy)
        reason == "computer_offline" -> Tone.Down to Words(R.string.chats_presence_offline)
        reason == "sign_in_required" -> Tone.Waiting to Words(R.string.chats_presence_sign_in)
        reason == "usage_limit" -> Tone.Down to Words(R.string.chats_presence_usage)
        else -> Tone.Down to Words(R.string.chats_presence_unavailable)
    }

    /**
     * Why it cannot reply, as the backend words it; a backend older than that gets one plain sentence. Null while it can.
     * A Bot out of usage also says when it can reply again, worked out here so the time stays current.
     */
    fun note(now: Instant = Instant.now()): String? {
        if (state != "offline") return null
        val why = message?.takeIf { it.isNotBlank() } ?: Words(R.string.chats_presence_cannot_reply)
        val time = ResetsIn.of(resetsAt, now)?.takeIf { reason == "usage_limit" } ?: return why
        return Words(R.string.chats_presence_note, why, Words(R.string.chats_presence_usage_in, time.duration()))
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
    /** The artifacts an agent passed to the post, each a card under it that opens (#9029). */
    val artifacts: List<ToolCard> = emptyList(),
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
            // Only an agent's post carries artifacts, as on Desktop and iOS.
            val artifacts = if (type != "agent") emptyList() else message.parts.filterIsInstance<ChatPart.Tool>()
                .filter { it.toolName == "render_artifact" }.mapNotNull(ToolCard::from)
            if (text.isEmpty() && display.uploads.isEmpty() && downloads.isEmpty() && refs.isEmpty() && artifacts.isEmpty()) return null
            val sentAt = metadata["sentAt"]?.stringValue?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: message.createdAt
            val reply = metadata["replyTo"]
            val replyTo = reply?.get("authorName")?.stringValue?.takeIf { it.isNotEmpty() }?.let { author ->
                reply["text"]?.stringValue?.takeIf { it.isNotEmpty() }?.let { ChannelReply(reply["id"]?.stringValue, author, it) }
            }
            return ChannelPost(message.id, senderId, type == "agent", name,
                SenderAvatar.trusted(sender["avatarURL"]?.stringValue), text, display.uploads, downloads, sentAt, replyTo = replyTo, runtime = sender["agentRuntime"]?.stringValue,
                isRecord = record,
                inboxRequest = metadata["requestId"]?.stringValue?.takeIf { metadata["answeredIn"]?.stringValue == "inbox" && it.isNotEmpty() },
                reactions = message.reactions, refs = refs, artifacts = artifacts)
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
                  cards: List<Pair<Instant, ToolCard>> = emptyList(),
                  fallback: ChannelAgent? = null): List<ChannelItem> {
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
            // A post that carries a call shows it once, under its own words.
            val carried = posts.flatMap { post -> post.artifacts.map { it.id } }.toSet()
            cards.filterNot { it.second.id in carried }.forEach { (at, card) -> rows += Timed(at, rows.size, ChannelItem.Card(card)) }
            val sorted = rows.sortedWith(compareBy<Timed>({ it.at }, { it.order })).map { it.item }
            return when {
                typing.isNotEmpty() -> sorted + ChannelItem.Typing(typing)
                fallback != null -> sorted + ChannelItem.Typing(listOf(fallback), fallback = true)
                else -> sorted
            }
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
    /** While a live voice call runs: the Bot's posts since it began wait until it ends. */
    data object VoiceTranscriptHeld : ChannelItem() { override val key get() = "live-voice.transcript-held" }
    /** "Answered in Inbox", under the last post of a person's answers to one question card. */
    data class AnsweredInInbox(val post: ChannelPost) : ChannelItem() { override val key get() = "answered.${post.id}" }
    /** A record Nuphos left in the chat: an answer to a question, or a new owner. */
    data class Record(override val key: String, val text: String) : ChannelItem()
    /** Agents in a turn right now, or a 1:1 Bot working without a live typing line. */
    data class Typing(val agents: List<ChannelAgent>, val fallback: Boolean = false) : ChannelItem() { override val key get() = "typing" }
    /** In a Bot's chat: a question the Bot or an agent under it waits on. */
    data class Question(val question: BotQuestion) : ChannelItem() { override val key get() = "question.${question.id}" }
    /** In a Bot's chat: an artifact or chart the Bot made in its own conversation, for a viewer who may open it. */
    data class Card(val card: ToolCard) : ChannelItem() { override val key get() = "card.${card.id}" }
}
