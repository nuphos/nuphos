package ai.nuphos.android.ui.chats

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.outlined.PersonRemove
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.agent.ConversationRowAction

internal class BotActionLabels(val archive: String, val turnIntoTask: String, val watch: String,
    val unwatch: String, val rename: String, val unlink: String)

/**
 * iOS's rowActions for a Bot (AgentPage.swift), in its order: Archive, Turn into a Task,
 * Watch or Unwatch, Rename, Unlink. Pin comes before them and is not in this list.
 */
internal fun botRowActions(
    store: AgentStore, bot: AgentConversation, labels: BotActionLabels,
    archive: () -> Unit, turnIntoTask: () -> Unit, watch: () -> Unit, rename: () -> Unit, unlink: () -> Unit,
): List<ConversationRowAction> = buildList {
    // iOS's ownsChat: the owner, on a chat that isn't read-only.
    val owns = bot.isOwner == true && bot.readOnly != true
    val busy = store.rowActionSessionId != null
    if (store.canArchiveBot(bot.sessionId))
        add(ConversationRowAction("archive", labels.archive, Icons.Outlined.Archive, store.archivingBotId == null, archive))
    if (owns && bot.isBot && store.canSetBot(bot))
        add(ConversationRowAction("bot", labels.turnIntoTask, Icons.Outlined.PersonRemove, !busy, turnIntoTask))
    if (store.canWatch(bot))
        add(ConversationRowAction("watch", if (bot.watching == true) labels.unwatch else labels.watch,
            if (bot.watching == true) Icons.Outlined.NotificationsOff else Icons.Outlined.Notifications,
            !store.isChangingWatch(bot.sessionId), watch))
    if (owns && store.canRename(bot))
        add(ConversationRowAction("rename", labels.rename, Icons.Outlined.Edit, !busy, rename))
    if (owns && store.canUnlink(bot))
        add(ConversationRowAction("unlink", labels.unlink, Icons.Outlined.LinkOff, store.unlinkingSessionId == null, unlink))
}
