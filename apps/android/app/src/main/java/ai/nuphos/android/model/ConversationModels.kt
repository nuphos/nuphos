package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.Instants
import ai.nuphos.android.data.JsonValue
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import java.time.Instant

object InstantAsStringSerializer : KSerializer<Instant> {
    override val descriptor = PrimitiveSerialDescriptor("Instant", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: Instant) = encoder.encodeString(value.toString())
    override fun deserialize(decoder: Decoder): Instant =
        Instants.parse(decoder.decodeString()) ?: Instant.EPOCH
}

object InstantAsStringSerializerNullable : KSerializer<Instant?> {
    private val delegate = String.serializer().nullable
    override val descriptor = delegate.descriptor
    override fun serialize(encoder: Encoder, value: Instant?) =
        delegate.serialize(encoder, value?.toString())
    override fun deserialize(decoder: Decoder): Instant? =
        Instants.parse(delegate.deserialize(decoder))
}

private val GroupPhotoShape = Regex("^[A-Za-z0-9+/]+={0,2}$")

/**
 * A group chat's photo as the backend sends it, the base64 of a small WebP (`groupPhotoSrc` on
 * Desktop): its bytes, or null for anything that is not such a photo.
 */
fun groupPhotoBytes(photo: String?): ByteArray? =
    photo?.takeIf { it.length <= 64_000 && GroupPhotoShape.matches(it) }
        ?.let { runCatching { java.util.Base64.getDecoder().decode(it) }.getOrNull() }

@Serializable
data class ConversationWorkspace(val path: String? = null)

@Serializable
data class AgentConversation(
    val sessionId: String,
    val teamId: String? = null,
    val title: String = "",
    val firstMessage: String = "",
    val messageCount: Int = 0,
    @Serializable(with = InstantAsStringSerializer::class)
    val createdAt: Instant = Instant.EPOCH,
    @Serializable(with = InstantAsStringSerializer::class)
    val lastActiveAt: Instant = Instant.EPOCH,
    @Serializable(with = InstantAsStringSerializerNullable::class)
    val archivedAt: Instant? = null,
    val owner: Owner? = null,
    val isOwner: Boolean? = null,
    val watching: Boolean? = null,
    val readOnly: Boolean? = null,
    val tokenUsage: TokenUsage? = null,
    val activitySource: ActivitySource? = null,
    val activeRun: JsonValue? = null,
    val runtimeState: JsonValue? = null,
    val activitySeq: JsonValue? = null,
    val readSeq: JsonValue? = null,
    val unread: JsonValue? = null,
    val parentSessionId: String? = null,
    val canManage: Boolean? = null,
    /** The owner archives it for everyone; someone else in a Task, for themselves. */
    val canArchive: Boolean? = null,
    val agentRuntime: String? = null,
    val runtimeId: String? = null,
    val runtimeLabel: String? = null,
    /** `channel` for a chat where people and agents talk; null for an agent. */
    val kind: String? = null,
    /** Started as a group chat: never a Bot's 1:1 chat, even with one Bot in it. */
    val group: Boolean? = null,
    /** A chat a Bot opened with a teammate's Bot: the viewer is not part of it, so Bots does not list it. */
    val botToBot: Boolean? = null,
    /** A chat's icon: up to two members other than the viewer, whoever spoke last first. */
    val faces: List<ChatFace>? = null,
    /** A group chat's own photo, base64 WebP, which its icon shows in place of the faces. */
    val groupPhoto: String? = null,
    /** A Bot's: whether it can reply now, as a chat's member list shows it. */
    val presence: BotPresence? = null,
    /** A Bot's face, e.g. `05-rembrandt`; null for a Task. */
    val avatar: String? = null,
    /** The tint a Bot's face sits on, e.g. `sky`; null for none. */
    val avatarBackground: String? = null,
    /** A chat's newest post. Read through [lastPost], so a bad value only costs the preview. */
    val lastMessage: JsonValue? = null,
    /** Open `request_user_decision` questions, oldest first; list rows carry only the open ones. */
    val inputRequests: List<InputRequest>? = null,
    val botOnboarding: String? = null,
    /** A Bot's standing instructions, in full; its owner rewrites them in Bot details (#4084). */
    val instructions: String? = null,
    /** The folder a Task works in; Tasks group under it as projects, as on Desktop and iOS. */
    val workspace: ConversationWorkspace? = null,
) {
    @Transient
    val id: String get() = sessionId

    /** A project row on Tasks, which stands for a folder rather than a conversation. */
    val isProject: Boolean get() = sessionId.startsWith(ai.nuphos.android.session.ConversationNesting.PROJECT_PREFIX)

    val displayTitle: String
        get() = title.ifEmpty { firstMessage.ifEmpty { Words(R.string.convtext_untitled_task) } }

    val isArchived: Boolean get() = archivedAt != null

    val isChannel: Boolean get() = kind == "channel"

    /** An agent with a face: a Bot, talked to in its 1:1 chat. */
    val isBot: Boolean get() = avatar != null && !isChannel
    /**
     * The oldest open question waiting on the viewer, in the Inbox's order: when it was asked, then its id.
     * A question its owner snoozed until a time still to come waits on nobody till then,
     * and a Bot's own setup preferences don't count while it is being set up.
     */
    val waitingOn: InputRequest? get() = waitingOn(Instant.now())

    /** [waitingOn] at [now]: a snoozed question stays open where it was asked, but waits on nobody till its time. */
    fun waitingOn(now: Instant): InputRequest? {
        val onboarding = botOnboarding == "pending" || botOnboarding == "active"
        return inputRequests.orEmpty().filter { (!onboarding || it.category != "preference") && !it.snoozed(now) }
            .minWithOrNull(compareBy({ it.askedAt.orEmpty() }, { it.id }))
    }

    /** An open question waits on the viewer. */
    val isWaiting: Boolean get() = waitingOn != null

    /** [isWaiting] at [now]. */
    fun waiting(now: Instant): Boolean = waitingOn(now) != null

    /** The Bot this chat is the 1:1 of: its one other member is an agent with a face. */
    val botId: String? get() = faces?.takeIf { isChannel && group != true }?.botFace?.id

    /** The Bot of this 1:1 chat is in a turn that answers it: the chat's dots, which its row shows in place of [previewLine]. */
    fun botTyping(typingIn: (botId: String, chatId: String) -> Boolean): Boolean = botId?.let { typingIn(it, sessionId) } == true

    val lastPost: LastPost?
        get() = lastMessage?.get("text")?.stringValue?.let {
            LastPost(it, lastMessage["from"]?.stringValue, lastMessage["mine"]?.boolValue)
        }

    /**
     * The list's preview line; a post with only files says so. Only a chat with more than one other
     * member names who posted: in a 1:1 the row already is the sender.
     */
    val previewLine: String? get() = lastPost?.let { post ->
        val text = post.text.ifBlank { Words(R.string.convtext_attachment) }
        if (post.from != null && (faces?.size ?: 0) > 1) "${post.from}: $text" else text
    }

    data class LastPost(val text: String, val from: String?, val mine: Boolean? = null)

    @Serializable
    data class Owner(
        val id: String,
        val name: String? = null,
        val email: String? = null,
        val avatarURL: String? = null,
        val deactivated: Boolean? = null,
    ) {
        val displayName: String
            get() = name?.takeIf { it.isNotEmpty() } ?: email?.takeIf { it.isNotEmpty() } ?: Words(R.string.convtext_user)
    }

    @Serializable
    data class TokenUsage(val costUsd: Double? = null)

    @Serializable
    data class ActivitySource(
        val origin: String,
        val linkedSlackThread: Boolean? = null,
    )
}

/** A member a chat's icon shows: a person, or an agent by its session (`ChannelFace` on desktop). */
@Serializable
data class ChatFace(
    val id: String,
    val name: String,
    val avatarURL: String? = null,
    val agent: Agent? = null,
) {
    @Serializable
    data class Agent(val avatar: String? = null, val provider: String? = null, val avatarBackground: String? = null)
}

/** A question still waiting on the conversation's owner. */
@Serializable
data class InputRequest(
    val id: String,
    val category: String? = null,
    val question: String = "",
    val options: List<String>? = null,
    /** ISO time it was asked. */
    val askedAt: String? = null,
    /** Markdown the agent wrote to decide from: context, findings, links, risks. */
    val body: String? = null,
    /** Transfer groups the agent attached to decide from, shown as file cards under the body. */
    val files: List<String>? = null,
    /** The plan an approval decides: answered with its Approve or Reject, never in words. */
    val planId: String? = null,
    /** An integration question's providers (any access answers it), or the exact credentials it names. */
    val providers: List<String>? = null,
    val credentials: List<CredentialRef>? = null,
    /** A secret only the user can type, in its masked card in the conversation that asked. */
    val secretName: String? = null,
    /** A web form's details asked together in that card, and the site they are entered on. */
    val fields: List<FormField>? = null,
    val site: String? = null,
    /** A secret sealed for a connector: its answer is a handle, not a file. */
    val forConnector: Boolean? = null,
    /** Any number of [options] may be picked. */
    val multiSelect: Boolean? = null,
    /** Related questions answered together; [question] is their headline. */
    val questions: List<DecisionQuestion>? = null,
    /** ISO time its owner snoozed it until: out of their Inbox till then, still open where it was asked. */
    val snoozedUntil: String? = null,
    val desktop: ComputerDesktop? = null,
) {
    /** Its owner set it aside until a time still to come. */
    fun snoozed(now: Instant): Boolean = Instants.parse(snoozedUntil)?.isAfter(now) == true
}

@Serializable
data class ComputerDesktop(val deviceId: String, val display: Int, val title: String)

/** One input of a card that asks for a web form's details: its file name and what the person reads. */
@Serializable
data class FormField(val name: String, val label: String)

/** One of the questions a several-question card answers together. */
@Serializable
data class DecisionQuestion(
    val question: String = "",
    val options: List<String>? = null,
    val multiSelect: Boolean? = null,
)

/** A credential an integration question names: `{provider: "personal", id: "github"}` is the member's own. */
@Serializable
data class CredentialRef(val provider: String, val id: String)

/** The Bot a chat with these faces is the 1:1 of: its one other member is an agent with a face. */
val List<ChatFace>.botFace: ChatFace? get() = singleOrNull()?.takeIf { it.agent?.avatar != null }

@Serializable
data class AgentConversationsPage(
    val conversations: List<AgentConversation> = emptyList(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
    val parents: List<AgentConversation>? = null,
) {
    /** Authorized ancestors supplied by the server; pagination stays on conversations. */
    val rows: List<AgentConversation>
        get() = (conversations + parents.orEmpty()).distinctBy { it.sessionId }
}

@Serializable
data class AgentConversationDetail(
    @Serializable(with = ReadableChatMessagesSerializer::class)
    val messages: List<ChatMessage> = emptyList(),
    val messagesFirstIndex: Int? = null,
    val activeRun: ActiveRun? = null,
    val watching: Boolean? = null,
    val readOnly: Boolean? = null,
    val isOwner: Boolean? = null,
    val canManage: Boolean? = null,
    val canArchive: Boolean? = null,
    /** Whether Share is offered: never on a Bot or a Task an agent opened. Null from an older server. */
    val shareable: Boolean? = null,
    val canCancelRun: Boolean? = null,
    val canRespondToRun: Boolean? = null,
    val agentRuntime: String? = null,
    val runtimeId: String? = null,
    val runtimeLabel: String? = null,
    val runtimeState: JsonValue? = null,
    val transcriptUpdatedAt: String? = null,
    val activitySeq: JsonValue? = null,
    val readSeq: JsonValue? = null,
    val unread: JsonValue? = null,
    val title: String? = null,
    @Serializable(with = InstantAsStringSerializerNullable::class)
    val archivedAt: Instant? = null,
    val credentialAccess: JsonValue? = null,
    /** A Task under a Bot: the conversation whose credentials, computers and permission mode it uses. */
    val credentialSource: JsonValue? = null,
    val timelineEvents: List<TimelineEvent> = emptyList(),
    /** Answered questions whose agent has not run the answer yet, with the line their row shows. */
    val waitingAnswers: List<WaitingAnswer> = emptyList(),
    val promptSuggestion: String? = null,
    /** `channel` for a chat; such a session never runs an agent turn of its own. */
    val kind: String? = null,
    val messageCount: Int? = null,
    /** A chat's icon, as the list row carries it. */
    val faces: List<ChatFace> = emptyList(),
    /** A group chat's own photo, as the list row carries it. */
    val groupPhoto: String? = null,
    /** Started as a group chat: never a Bot's 1:1 chat, even with one Bot in it. */
    val group: Boolean? = null,
    val avatar: String? = null,
    /** The Bot whose questions the backend asks in this chat, for its owner, named chat or not. */
    val questionsBotId: String? = null,
) {
    val isChannel: Boolean get() = kind == "channel"

    /** The Bot this chat is the 1:1 of, as the list row's `botId` decides it. */
    val botId: String? get() = faces.takeIf { group != true }?.botFace?.id

    @Serializable
    data class WaitingAnswer(val requestId: String, val note: String)

    @Serializable
    data class TimelineEvent(
        @Serializable(with = InstantAsStringSerializer::class) val at: Instant,
        val text: String,
        val kind: String? = null,
    )
    @Serializable
    data class ActiveRun(
        val streamId: String,
        val startedAt: String? = null,
    )
}

enum class HistoryTime {
    ;

    companion object {
        fun format(instant: Instant, now: Instant = Instant.now()): String {
            val seconds = maxOf(0L, now.epochSecond - instant.epochSecond)
            val minutes = (seconds / 60).toInt()
            if (minutes < 1) return Words(R.string.convtext_age_now)
            if (minutes < 60) return Words(R.string.convtext_age_minutes, minutes)
            val hours = minutes / 60
            if (hours < 24) return plural(R.plurals.convtext_age_hours, hours)
            val days = hours / 24
            if (days < 30) return plural(R.plurals.convtext_age_days, days)
            val months = days / 30
            if (months < 12) return plural(R.plurals.convtext_age_months, months)
            return plural(R.plurals.convtext_age_years, months / 12)
        }

        /**
         * A list row's stamp, as Messages dates a chat (and as iOS's `HistoryTime.stamp`): the time today,
         * then Yesterday, the weekday within the week, and a short date after that.
         */
        fun stamp(
            instant: Instant,
            now: Instant = Instant.now(),
            zone: java.time.ZoneId = java.time.ZoneId.systemDefault(),
            locale: java.util.Locale = java.util.Locale.getDefault(),
        ): String {
            val date = instant.atZone(zone).toLocalDate()
            val days = java.time.temporal.ChronoUnit.DAYS.between(date, now.atZone(zone).toLocalDate())
            return when {
                days <= 0 -> java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT)
                    .withLocale(locale).withZone(zone).format(instant)
                days == 1L -> Words(R.string.convtext_yesterday)
                days < 7 -> java.time.format.DateTimeFormatter.ofPattern("EEEE", locale).format(date)
                else -> {
                    // The locale's short date, with the year cut to two digits.
                    val pattern = java.time.format.DateTimeFormatterBuilder.getLocalizedDateTimePattern(
                        java.time.format.FormatStyle.SHORT, null, java.time.chrono.IsoChronology.INSTANCE, locale,
                    ).replace(Regex("y+"), "yy")
                    java.time.format.DateTimeFormatter.ofPattern(pattern, locale).format(date)
                }
            }
        }

        private fun plural(id: Int, n: Int) = Words.plural(id, n, n)
    }
}

object ChatTime {
    const val SEPARATOR_SECONDS = 15 * 60L

    fun label(date: Instant, now: Instant = Instant.now()): String {
        val seconds = now.epochSecond - date.epochSecond
        if (seconds < 60) return Words(R.string.convtext_just_now)
        val minutes = (seconds / 60).toInt()
        if (minutes < 60) return Words(R.string.convtext_minutes_ago, minutes)
        val hours = minutes / 60
        if (hours <= 3) return Words(R.string.convtext_hours_ago, hours)
        val time = java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT)
            .withZone(java.time.ZoneId.systemDefault())
            .format(date)
        val zone = java.time.ZoneId.systemDefault()
        val days = java.time.temporal.ChronoUnit.DAYS.between(
            date.atZone(zone).toLocalDate(),
            now.atZone(zone).toLocalDate(),
        ).toInt()
        return when (days) {
            0 -> time
            1 -> Words(R.string.convtext_yesterday_at, time)
            2 -> Words(R.string.convtext_two_days_ago_at, time)
            else -> {
                val sameYear = date.atZone(zone).year == now.atZone(zone).year
                val day = if (sameYear) {
                    java.time.format.DateTimeFormatter.ofPattern("MM/dd").withZone(zone).format(date)
                } else {
                    java.time.format.DateTimeFormatter.ofPattern("MM/dd/yyyy").withZone(zone).format(date)
                }
                Words(if (sameYear) R.string.convtext_time_day else R.string.convtext_time_date, time, day)
            }
        }
    }

    fun showsTimestamp(date: Instant?, previous: Instant?): Boolean {
        if (date == null) return false
        if (previous == null) return true
        // After a pause or on a new day, as in iMessage.
        val zone = java.time.ZoneId.systemDefault()
        return date.epochSecond - previous.epochSecond > SEPARATOR_SECONDS ||
            date.atZone(zone).toLocalDate() > previous.atZone(zone).toLocalDate()
    }
}

object PlanLink {
    data class Target(val teamId: String, val planId: String)

    fun target(url: String): Target? = runCatching { target(java.net.URI(url)) }.getOrNull()

    fun target(uri: java.net.URI): Target? {
        val host = uri.host?.lowercase()
        if (host != null) {
            val selfHosted = !ai.nuphos.android.data.BackendOrigin.isCloud()
            val own = java.net.URI(ai.nuphos.android.data.NuphosWeb.SITE_URL)
            if (selfHosted) {
                if (uri.scheme != own.scheme || uri.rawAuthority != own.rawAuthority) return null
            } else if (host != "nuphos.ai" && !host.endsWith(".nuphos.ai")) return null
        } else if (uri.scheme != null) {
            return null
        }
        val parts = uri.path.orEmpty().trim('/').split('/').filter { it.isNotEmpty() }
        if (parts.size < 4 || parts[0] != "teams" || parts[2] != "plans") return null
        if (parts[1].isEmpty() || parts[3].isEmpty()) return null
        return Target(parts[1], parts[3])
    }
}

/**
 * What the Bots page lists: every chat but Bot-to-Bot ones, as on Desktop, and each Bot that has
 * no 1:1 chat yet, newest first.
 * [bots] is the server's Bots listing, so a Bot far back in the history is listed too.
 */
fun botsList(channels: List<AgentConversation>, bots: List<AgentConversation>): List<AgentConversation> {
    val listed = channels.filter { it.botToBot != true }
    val chatted = listed.mapNotNull { it.botId }.toSet()
    val unchatted = bots.filter { it.isBot && !it.isArchived && it.sessionId !in chatted }
    return (listed + unchatted).sortedByDescending { it.lastActiveAt }
}
