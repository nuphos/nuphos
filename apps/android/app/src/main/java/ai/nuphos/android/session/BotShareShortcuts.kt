package ai.nuphos.android.session

import android.content.Context
import android.content.Intent
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.net.toUri
import ai.nuphos.android.MainActivity
import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.notifications.NotificationAvatars
import ai.nuphos.android.notifications.NotificationSender
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Direct Share for Bots (#5751), as iOS suggests them through its share sheet: a post in a Bot's
 * 1:1 chat pushes a long-lived sharing shortcut for that Bot, and a share through it opens the
 * Bot's chat. Sign-out forgets them all, so the next account never sees the last one's Bots, and each
 * listing of the selected workspace's Bots forgets any Bot it no longer has.
 */
object BotShareShortcuts {
    /** Matches the share-target in res/xml/shortcuts.xml. */
    const val CATEGORY = "ai.nuphos.android.category.BOT_SHARE"
    private const val PREFIX = "bot:"

    fun id(botId: String) = PREFIX + botId

    /** The Bot a shortcut names; null for anything that isn't one of these shortcuts. */
    fun botId(shortcutId: String?): String? =
        shortcutId?.takeIf { it.startsWith(PREFIX) }?.removePrefix(PREFIX)?.takeIf { it.isNotBlank() }

    /**
     * The Bot to open for a shortcut, only when it is one of the viewer's Bots in the current
     * workspace. A Task, a chat, an unknown or another workspace's id opens New task instead; iOS has no New task path and only shares to Bots.
     */
    fun bot(botId: String?, bots: List<AgentConversation>): AgentConversation? =
        botId?.let { id -> bots.firstOrNull { it.sessionId == id && it.isBot } }

    /** The link a shortcut opens: the app's own chat link for the selected server, as its link parser reads it. */
    fun chatLink(teamId: String, chatId: String): String = ConversationLink(teamId, chatId).url

    /**
     * Suggests [bot] in the share sheet; [allowed] is checked again once its face is drawn. Tapping the
     * shortcut itself opens [chatId], the Bot's 1:1 chat in [teamId].
     */
    fun push(context: Context, bot: AgentConversation, teamId: String, chatId: String, scope: CoroutineScope, allowed: () -> Boolean) {
        val chat = chatLink(teamId, chatId).toUri()
        val name = bot.displayTitle
        scope.launch(Dispatchers.Main.immediate) {
            val face = withContext(Dispatchers.Default) {
                val file = bot.avatar?.let { BotAvatars.named(it) } ?: BotAvatars.file(bot.sessionId)
                NotificationAvatars.bitmap(context, NotificationSender(name, file, bot.agentRuntime, bot.avatarBackground))
            }
            if (!allowed()) return@launch
            val icon = face?.let { IconCompat.createWithBitmap(it) } ?: IconCompat.createWithResource(context, R.mipmap.ic_launcher)
            val person = Person.Builder().setName(name).setKey(bot.sessionId).setBot(true).setIcon(icon).build()
            val shortcut = ShortcutInfoCompat.Builder(context, id(bot.sessionId))
                .setShortLabel(name)
                .setLongLabel(name)
                .setIcon(icon)
                .setPerson(person)
                .setLongLived(true)
                .setCategories(setOf(CATEGORY))
                .setIntent(Intent(Intent.ACTION_VIEW, chat, context, MainActivity::class.java))
                .build()
            runCatching { ShortcutManagerCompat.pushDynamicShortcut(context, shortcut) }
        }
    }

    /** Every Bot shortcut, dynamic or kept by the system, is gone. */
    fun forgetAll(context: Context) = forget(context) { true }

    /**
     * Keeps only the shortcuts of [botIds], the selected workspace's Bots as just listed: a Bot that was
     * archived or deleted, or one from another team or a team the viewer left, stops being suggested.
     */
    fun reconcile(context: Context, botIds: Set<String>) = forget(context) { it !in botIds }

    private fun forget(context: Context, gone: (String) -> Boolean) {
        runCatching {
            val ids = ShortcutManagerCompat.getShortcuts(context,
                ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED)
                .map { it.id }.filter { id -> botId(id)?.let(gone) == true }
            if (ids.isNotEmpty()) {
                ShortcutManagerCompat.removeLongLivedShortcuts(context, ids)
                ShortcutManagerCompat.removeDynamicShortcuts(context, ids)
            }
        }
    }
}
