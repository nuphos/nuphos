package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import kotlinx.coroutines.CancellationException
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import ai.nuphos.android.data.ConversationActions
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAuthSession
import kotlinx.coroutines.launch
import ai.nuphos.android.R
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.components.NuphosMenu

@Composable
fun ConversationMenu(session: ChatSession, store: AgentStore, onArchived: () -> Unit, onOpenDesktop: () -> Unit, onOpenConversation: (String) -> Unit, onOpenConnectors: () -> Unit, onChooseRuntime: (() -> Unit)? = null) {
    val scope = rememberCoroutineScope()
    var open by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    var share by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    var rename by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    var archive by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    var title by remember(session, store.workspaceRevision) { mutableStateOf(session.title) }
    var busy by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val actionFailed = stringResource(R.string.chat_action_failed_retry)
    var dock by remember(session) { mutableStateOf(false) }
    val context = LocalContext.current
    fun copy(label: String, text: String) =
        (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(label, text))
    fun perform(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try { block() } catch (e: Exception) { if (e is CancellationException) throw e; error = e.message ?: actionFailed }
            finally { busy = false }
        }
    }
    // Keep the popup's anchor local to the toolbar button rather than the
    // containing app bar. Logical end positioning also works in RTL.
    Box {
    ai.nuphos.android.ui.components.NuphosMoreButton(onClick = { open = true }, contentDescription = stringResource(R.string.chat_task_actions))
    // iOS `taskOptions` (ConversationView.swift): its order, icons and gating.
    NuphosMenu(expanded = open, onDismissRequest = { open = false }) {
        val link = ConversationActions.shareUrl(session.teamId, session.sessionId)
        val items = TaskMenu.items(isNew = session.isNew, owner = session.isOwner, canManage = session.canManage,
            shareable = session.shareable && session.loaded && session.loadError == null, hasLink = link != null,
            canWatch = session.canWatch, canChooseRuntime = onChooseRuntime != null, canArchive = session.canArchive)
        val linkLabel = stringResource(R.string.chat_share_clip_label)
        val copyId = stringResource(if (session.isBot) R.string.chat_menu_copy_bot_id else R.string.chat_menu_copy_task_id)
        for (item in items) when (item) {
            // Work tools holds the Desktop and the browser tabs, as the iOS dock does.
            TaskMenu.Item.WorkTools -> NuphosMenuItem(text = stringResource(R.string.chat_menu_work_tools),
                leadingIcon = { Icon(painterResource(R.drawable.dock_lucide_monitor), null, tint = it) }, onClick = { open = false; dock = true })
            TaskMenu.Item.Share -> NuphosMenuItem(text = stringResource(R.string.chat_share_add_people),
                leadingIcon = { Icon(Icons.Outlined.PersonAdd, null, tint = it) }, onClick = { open = false; share = true })
            // Desktop's Copy menu: every chat has a link and an ID, shareable or not.
            TaskMenu.Item.CopyLink -> NuphosMenuItem(text = stringResource(R.string.chat_share_copy_link),
                leadingIcon = { Icon(painterResource(R.drawable.dock_lucide_link), null, tint = it) }, onClick = { open = false; copy(linkLabel, link!!) })
            TaskMenu.Item.CopyId -> NuphosMenuItem(text = copyId,
                leadingIcon = { Icon(Icons.Outlined.ContentCopy, null, tint = it) }, onClick = { open = false; copy(copyId, session.sessionId) })
            TaskMenu.Item.Watch -> NuphosMenuItem(
                text = if (session.watching == true) stringResource(R.string.chat_menu_unwatch) else stringResource(R.string.chat_menu_watch),
                leadingIcon = { Icon(if (session.watching == true) Icons.Outlined.NotificationsOff else Icons.Outlined.Notifications, null, tint = it) },
                enabled = !busy && !store.isChangingWatch(session.sessionId),
                onClick = { open = false; perform { store.setWatching(session); error = store.watchError } },
            )
            TaskMenu.Item.Rename -> NuphosMenuItem(text = stringResource(R.string.chat_menu_rename),
                leadingIcon = { Icon(Icons.Outlined.Edit, null, tint = it) }, enabled = !busy, onClick = { open = false; title = session.title; rename = true })
            // iOS disables it while the agent is answering.
            TaskMenu.Item.SwitchRuntime -> NuphosMenuItem(text = stringResource(R.string.chat_switch_runtime),
                leadingIcon = { Icon(Icons.Outlined.SwapHoriz, null, tint = it) },
                enabled = !busy && session.canMoveAgent && !session.isStreaming, onClick = { open = false; onChooseRuntime?.invoke() })
            // Someone else in a Task archives it for themselves alone (#3686).
            TaskMenu.Item.Archive -> NuphosMenuItem(
                text = if (session.isArchived) stringResource(R.string.chat_menu_restore) else stringResource(R.string.chat_menu_archive),
                leadingIcon = { Icon(if (session.isArchived) Icons.Outlined.Unarchive else Icons.Outlined.Archive, null, tint = it) },
                // Restoring needs no Bot check: an archived Bot is restored like a Task.
                enabled = !busy && (!session.isBot || session.isArchived || store.canArchiveBot(session.sessionId)), onClick = {
                    open = false
                    when (TaskMenu.archive(isBot = session.isBot, archived = session.isArchived)) {
                        TaskMenu.Archive.ConfirmBot -> archive = true
                        TaskMenu.Archive.Restore -> perform { store.archive(session, false) }
                        TaskMenu.Archive.Now -> perform { store.archive(session, true); onArchived() }
                    }
                })
        }
    }
    }
    if (dock && session.isOwner && session.canManage) BrowserDockDialog(session, store, onOpenDesktop, onOpenConversation, onOpenConnectors) { dock = false }
    if (share && session.shareable) {
        val sharing = remember(session) { session.sharingState() }
        ShareSessionSheet(sharing, ConversationActions.shareUrl(session.teamId, session.sessionId), LocalAuthSession.current.user?.id) { share = false }
    }
    if (rename) NuphosAlertDialog(onDismissRequest = { if (!busy) rename = false }, title = { Text(stringResource(R.string.chat_rename_task_title)) },
        text = { ai.nuphos.android.ui.components.NuphosFormField(value = title, onValueChange = { title = it }, label = { Text(stringResource(R.string.chat_rename_title_label)) }, enabled = !busy, singleLine = true) },
        confirmButton = { NuphosDialogButton(enabled = !busy && ConversationActions.validTitle(title) != null, onClick = { perform { store.rename(session, title); rename = false } }) { Text(stringResource(R.string.chat_save)) } },
        dismissButton = { NuphosDialogButton(enabled = !busy, onClick = { rename = false }) { Text(stringResource(R.string.cancel)) } })
    if (archive && session.isBot) ai.nuphos.android.ui.agent.ArchiveBotDialog(store, session.sessionId) { archive = false }
    if (error != null) NuphosAlertDialog(onDismissRequest = { error = null }, title = { Text(stringResource(R.string.chat_update_task_failed)) }, text = { Text(error.orEmpty()) }, confirmButton = { NuphosDialogButton(onClick = { error = null }) { Text(stringResource(R.string.chat_ok)) } })
}

/** iOS `taskOptions` (ConversationView.swift): which items the Task's More menu lists, in its order. */
internal object TaskMenu {
    enum class Item { WorkTools, Share, CopyLink, CopyId, Watch, Rename, SwitchRuntime, Archive }
    enum class Archive { ConfirmBot, Restore, Now }

    fun items(isNew: Boolean, owner: Boolean, canManage: Boolean, shareable: Boolean, hasLink: Boolean,
              canWatch: Boolean, canChooseRuntime: Boolean, canArchive: Boolean): List<Item> = buildList {
        // The dock shows the owner's own computer, so only the owner gets it.
        if (!isNew && owner && canManage) add(Item.WorkTools)
        if (shareable) add(Item.Share)
        if (!isNew && hasLink) { add(Item.CopyLink); add(Item.CopyId) }
        if (canWatch) add(Item.Watch)
        if (canManage) {
            add(Item.Rename)
            if (canChooseRuntime) add(Item.SwitchRuntime)
        }
        if (canArchive) add(Item.Archive)
    }

    /** Only archiving a Bot asks first, as on iOS. Every restore, a Bot's too, happens at once. */
    fun archive(isBot: Boolean, archived: Boolean): Archive = when {
        archived -> Archive.Restore
        isBot -> Archive.ConfirmBot
        else -> Archive.Now
    }
}
