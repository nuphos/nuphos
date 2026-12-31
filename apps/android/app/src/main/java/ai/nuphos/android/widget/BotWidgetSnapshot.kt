package ai.nuphos.android.widget

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.botsList
import ai.nuphos.android.ui.chats.PinStatus
import ai.nuphos.android.ui.chats.pinStatus
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File

/**
 * What the Bot widgets show (#5803), as on iOS. The app writes it, a push patches the one Bot it is
 * about, and the widget only reads it: the widget never calls the API and never holds a token.
 * No file means signed out.
 */
@Serializable
data class BotWidgetSnapshot(
    /** The selected team's Bots, as its Bots page lists them. */
    val bots: List<Bot>,
) {
    /** Most important first: a question waits on the viewer, then a turn runs, then a reply is unread. */
    @Serializable
    enum class State {
        @SerialName("waiting") Waiting,
        @SerialName("running") Running,
        @SerialName("unread") Unread,
        @SerialName("read") Read,
    }

    @Serializable
    data class Bot(
        val teamId: String,
        /** The Bots row a tap opens: the Bot's 1:1 chat, or the Bot when it has no chat yet. */
        val sessionId: String,
        /** The Bot itself, which a push may name instead of its chat. */
        val botId: String,
        val name: String,
        val avatar: String? = null,
        val avatarBackground: String? = null,
        val runtime: String? = null,
        /** Epoch milliseconds. */
        val lastActiveAt: Long,
        /** Plain text, first paragraph, at most 280 characters. */
        val lastMessage: String? = null,
        val state: State,
    ) {
        val id: String get() = "$teamId/$sessionId"
    }

    /**
     * Small, Automatic: the Bot that has waited on the viewer longest, else the newest unread reply.
     * Null is All caught up; a turn alone waits on nobody.
     */
    val automaticBot: Bot?
        get() = bots.filter { it.state == State.Waiting }.minByOrNull { it.lastActiveAt }
            ?: bots.filter { it.state == State.Unread }.maxByOrNull { it.lastActiveAt }

    /** Medium, Automatic: by state, then newest first. */
    val ranked: List<Bot>
        get() = bots.sortedWith(compareBy<Bot> { it.state.ordinal }.thenByDescending { it.lastActiveAt })

    /** All caught up: the most recently active Bots. */
    val recent: List<Bot> get() = bots.sortedByDescending { it.lastActiveAt }

    /** Medium: the picked Bots in the order picked, then Automatic fills the rest of three. */
    fun columns(picked: List<String>): List<Bot> {
        val mine = picked.mapNotNull { id -> bots.firstOrNull { it.id == id } }.distinct()
        return (mine + ranked.filter { it !in mine }).take(3)
    }

    companion object {
        const val MAX_POST = 280

        private val inline = listOf(
            Regex("!\\[([^\\]]*)]\\([^)]*\\)") to "$1",
            Regex("\\[([^\\]]*)]\\([^)]*\\)") to "$1",
            Regex("`([^`]*)`") to "$1",
            Regex("(\\*\\*|__)(.+?)\\1") to "$2",
            Regex("(?<![\\w*])([*_])(?!\\s)(.+?)(?<!\\s)\\1(?![\\w*])") to "$2",
            Regex("~~(.+?)~~") to "$1",
        )

        /** [markdown] without its inline marks. */
        fun unmarked(markdown: String): String = inline.fold(markdown) { text, (pattern, with) -> pattern.replace(text, with) }

        /** Markdown reduced to its first paragraph of plain text. */
        fun plain(markdown: String): String {
            val paragraph = markdown.replace("\r\n", "\n").split("\n\n").firstOrNull { it.isNotBlank() }.orEmpty()
            return unmarked(paragraph).replace('\n', ' ').trim().take(MAX_POST)
        }

        /**
         * The Bots the widgets show: every Bots row with a Bot, no group chat. [agents] are the
         * Bots and Tasks the state reads, as the pinned shelf reads them.
         */
        fun bots(team: String, channels: List<AgentConversation>, bots: List<AgentConversation>,
            agents: List<AgentConversation>): List<Bot> =
            botsList(channels, bots).mapNotNull { row ->
                val bot = if (row.isBot) row else row.botId?.let { id -> (bots + agents).firstOrNull { it.sessionId == id && it.isBot } }
                    ?: return@mapNotNull null
                Bot(
                    teamId = row.teamId ?: team, sessionId = row.sessionId, botId = bot.sessionId,
                    name = if (row.isChannel) row.title.ifBlank { row.faces?.singleOrNull()?.name?.takeIf { it.isNotBlank() } ?: bot.displayTitle }
                        else row.displayTitle,
                    avatar = bot.avatar, avatarBackground = bot.avatarBackground, runtime = bot.agentRuntime,
                    lastActiveAt = row.lastActiveAt.toEpochMilli(),
                    // The bubble is the Bot speaking: the viewer's own message is not its post (#6570).
                    lastMessage = row.lastPost?.takeIf { it.mine != true }?.text?.let(::plain),
                    state = when (pinStatus(row, agents)) {
                        PinStatus.Waiting -> State.Waiting
                        PinStatus.Running -> State.Running
                        PinStatus.Unread -> State.Unread
                        null -> State.Read
                    },
                )
            }
    }
}

/**
 * The snapshot file. Every change runs under one lock and lands through a rename, so the widget never
 * reads half a file and a push never overwrites a newer listing or a sign-out.
 */
object BotWidgetFiles {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val lock = Any()

    fun load(file: File): BotWidgetSnapshot? = synchronized(lock) { read(file) }

    /** Writes [bots] while [current]; true when the file changed. */
    fun write(file: File, bots: List<BotWidgetSnapshot.Bot>, current: () -> Boolean = { true }): Boolean = synchronized(lock) {
        if (!current()) return false
        val snapshot = BotWidgetSnapshot(bots)
        if (read(file) == snapshot) return false
        save(file, snapshot)
        true
    }

    /**
     * A push about a Bot or its chat: its newest post, unread, unless a question still waits on it.
     * Only when a snapshot exists, so a push never brings back a signed-out widget.
     */
    fun received(file: File, teamId: String, sessionId: String, text: String, now: Long = System.currentTimeMillis()): Boolean = synchronized(lock) {
        val snapshot = read(file) ?: return false
        val index = snapshot.bots.indexOfFirst { it.teamId == teamId && (it.sessionId == sessionId || it.botId == sessionId) }
        if (index < 0) return false
        val bot = snapshot.bots[index]
        val patched = if (bot.state == BotWidgetSnapshot.State.Waiting) bot.copy(lastMessage = BotWidgetSnapshot.plain(text))
            else bot.copy(lastMessage = BotWidgetSnapshot.plain(text), state = BotWidgetSnapshot.State.Unread, lastActiveAt = now)
        save(file, BotWidgetSnapshot(snapshot.bots.toMutableList().also { it[index] = patched }))
        true
    }

    /** Signing out leaves nothing behind for the widget. */
    fun clear(file: File): Boolean = synchronized(lock) { file.delete() }

    private fun read(file: File): BotWidgetSnapshot? =
        runCatching { json.decodeFromString(BotWidgetSnapshot.serializer(), file.readText()) }.getOrNull()

    private fun save(file: File, snapshot: BotWidgetSnapshot) {
        file.parentFile?.mkdirs()
        val temp = File(file.parentFile, "${file.name}.tmp")
        temp.writeText(json.encodeToString(BotWidgetSnapshot.serializer(), snapshot))
        if (!temp.renameTo(file)) { temp.delete(); error("Could not save the widget snapshot") }
    }
}

/** What a widget shows, read from the snapshot and its picks alone, as iOS's timeline entries. */
sealed interface BotWidgetEntry {
    data object SignedOut : BotWidgetEntry
    data object NoBots : BotWidgetEntry
    /** The picked Bot is gone: archived, deleted, or of a team no longer selected. */
    data object Missing : BotWidgetEntry
    data class One(val bot: BotWidgetSnapshot.Bot) : BotWidgetEntry
    data class CaughtUp(val bots: List<BotWidgetSnapshot.Bot>) : BotWidgetEntry
    data class Columns(val bots: List<BotWidgetSnapshot.Bot>) : BotWidgetEntry

    companion object {
        /** A picked Bot always, read or not; otherwise the Bot that needs the viewer, or All caught up. */
        fun small(snapshot: BotWidgetSnapshot?, picked: String?): BotWidgetEntry = when {
            snapshot == null -> SignedOut
            snapshot.bots.isEmpty() -> NoBots
            picked != null -> snapshot.bots.firstOrNull { it.id == picked }?.let(::One) ?: Missing
            else -> snapshot.automaticBot?.let(::One) ?: CaughtUp(snapshot.recent.take(5))
        }

        /** Picked Bots in the order picked, then the Bots that need the viewer first, three in all. */
        fun medium(snapshot: BotWidgetSnapshot?, picked: List<String>): BotWidgetEntry = when {
            snapshot == null -> SignedOut
            snapshot.bots.isEmpty() -> NoBots
            else -> Columns(snapshot.columns(picked))
        }
    }
}
