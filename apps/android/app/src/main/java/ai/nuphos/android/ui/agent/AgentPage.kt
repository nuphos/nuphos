package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.HorizontalDivider
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.runtime.saveable.rememberSaveable
import ai.nuphos.android.session.ConversationNesting
import ai.nuphos.android.session.ArchivedList
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.Unarchive
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Surface
import androidx.compose.material3.CircularProgressIndicator
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.RuntimeMark
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavHostController
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.HistoryStatus
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.components.SearchField
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgentPage(
    searching: Boolean,
    onSearchingChange: (Boolean) -> Unit,
    nav: NavHostController,
    showComposer: Boolean = true,
    selectedSessionId: String? = null,
    newChatComposer: @Composable () -> Unit = { NewChatComposer(nav) },
) {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(store, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            // Initial membership loading selects and loads the team itself.
            store.refreshOnResume()
        }
    }
    val auth = ai.nuphos.android.ui.LocalAuthSession.current
    val account = auth.user?.id
    val team = store.selectedTeam
    val revision = store.workspaceRevision
    val consentRevision = ai.nuphos.android.session.AiAccess.revision
    LaunchedEffect(store, team, revision) { store.loadCredentialOptions() }
    val authGeneration = auth.generation
    val rowInteractions = remember(store, revision, consentRevision, authGeneration, team?.id) { ConversationRowInteractions() }
    val rowOrder = store.conversations.map { it.sessionId to it.parentSessionId }
    LaunchedEffect(rowOrder, store.search) { rowInteractions.dismiss() }
    LaunchedEffect(listState.isScrollInProgress) { if (listState.isScrollInProgress) rowInteractions.dismiss() }
    var archiveTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<AgentConversation?>(null) }
    var renameTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<AgentConversation?>(null) }
    var botArchiveTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<String?>(null) }
    botArchiveTarget?.let { ArchiveBotDialog(store, it) { botArchiveTarget = null } }
    BotArchiveIssueDialog(store)
    if (store.rowActionError != null && archiveTarget == null && renameTarget == null) AlertDialog(
        onDismissRequest = { store.clearRowActionError() }, title = { Text(stringResource(R.string.agent_action_failed)) },
        text = { Text(store.rowActionError.orEmpty()) },
        confirmButton = { TextButton(onClick = { store.clearRowActionError(); scope.launch { store.reload() } }) { Text(stringResource(R.string.agent_refresh)) } },
    )
    archiveTarget?.takeIf { store.canArchive(it) }?.let { target ->
        val busy = store.rowActionSessionId != null
        AlertDialog(onDismissRequest = { if (!busy) { archiveTarget = null; store.clearRowActionError() } },
            title = { Text(stringResource(if (target.isArchived) R.string.agent_restore_task_title else R.string.agent_archive_task_title)) },
            text = { Column {
                Text(stringResource(if (target.isArchived) R.string.agent_restore_task_body else R.string.agent_archive_task_body))
                store.rowActionError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            } },
            confirmButton = { TextButton(enabled = !busy, onClick = { scope.launch {
                store.archive(target, !target.isArchived)
                if (store.rowActionError == null) archiveTarget = null
            } }) { Text(stringResource(if (busy) R.string.agent_saving else if (target.isArchived) R.string.agent_restore else R.string.agent_archive)) } },
            dismissButton = { TextButton(enabled = !busy, onClick = { archiveTarget = null; store.clearRowActionError() }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    renameTarget?.takeIf { store.canRename(it) }?.let { target ->
        var title by remember(target.sessionId) { mutableStateOf(target.displayTitle) }
        val busy = store.rowActionSessionId != null
        AlertDialog(onDismissRequest = { if (!busy) { renameTarget = null; store.clearRowActionError() } },
            title = { Text(stringResource(if (target.isBot) R.string.agent_rename_bot else R.string.agent_rename_task)) },
            text = { Column {
                OutlinedTextField(value = title, onValueChange = { title = it }, singleLine = true,
                    enabled = !busy, label = { Text(stringResource(R.string.agent_title)) }, isError = ai.nuphos.android.data.ConversationActions.validTitle(title) == null)
                store.rowActionError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            } },
            confirmButton = { TextButton(enabled = !busy && ai.nuphos.android.data.ConversationActions.validTitle(title) != null,
                onClick = { scope.launch { if (store.rename(target, title)) renameTarget = null } }) { Text(stringResource(if (busy) R.string.agent_saving else R.string.agent_save)) } },
            dismissButton = { TextButton(enabled = !busy, onClick = { renameTarget = null; store.clearRowActionError() }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    var unlinkTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<AgentConversation?>(null) }
    if (store.watchError != null) AlertDialog(onDismissRequest = { store.clearWatchError() },
        title = { Text(stringResource(R.string.agent_watch_failed)) }, text = { Text(store.watchError.orEmpty()) },
        confirmButton = { TextButton(onClick = { store.clearWatchError(); scope.launch { store.refreshWatchState() } }) { Text(stringResource(R.string.agent_refresh)) } })
    val target = unlinkTarget
    if (target != null && store.canUnlink(target)) {
        UnlinkConfirmation(target, store.unlinkingSessionId == target.sessionId, store.unlinkError,
            onDismiss = { if (store.unlinkingSessionId == null) { unlinkTarget = null; store.clearUnlinkError() } },
            onConfirm = { scope.launch {
                store.unlinkParent(target)
                if (store.unlinkError == null && store.unlinkingSessionId == null) unlinkTarget = null
            } })
    }

    var statusClock by remember(store) { mutableStateOf(RuntimeObservation.now()) }
    LaunchedEffect(store, store.historyRevision, store.conversations, statusClock) {
        val now = RuntimeObservation.now()
        val expiry = store.conversations.mapNotNull { store.historyObservation(it)?.runtime?.observedAt?.plus(12.0) }.filter { it > now }.minOrNull()
        if (expiry != null) { delay(((expiry - now) * 1000).toLong() + 1); statusClock = RuntimeObservation.now() }
    }
    var foldedIds by rememberSaveable(account, team?.id) { mutableStateOf(store.foldedThreadIds(account, team?.id).toList()) }
    val showInitialLoading = store.phase == AgentStore.Phase.Loading || store.phase == AgentStore.Phase.Idle
    val noProject = stringResource(R.string.agent_no_project)
    val tree = remember(store.conversations, foldedIds, account, noProject) {
        ConversationNesting.nest(ConversationNesting.withProjects(store.conversations, noProject), foldedIds.toSet(), account,
            groupSections = false, attention = { it.isWaiting || HistoryStatus.unread(it) })
    }
    LaunchedEffect(tree.rows.map { Triple(it.conversation.sessionId, it.depth, it.section) }) { rowInteractions.dismiss() }
    LaunchedEffect(listState, store.hasMore, store.conversations) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.map { it.key } }
            .collect { keys ->
                // Source tail IDs may be folded or move in tree order; the explicit footer remains available.
                if (store.hasMore && shouldLoadMore(keys, store.conversations.map { it.sessionId })) {
                    store.loadMore()
                }
            }
    }

    Column(Modifier.fillMaxSize().dismissRowActionsOnOutsidePress(rowInteractions)) {
        if (searching) {
            SearchField(
                value = store.search,
                onValueChange = store::updateSearch,
                placeholder = stringResource(R.string.search_chats),
                onCancel = {
                    store.updateSearch("")
                    onSearchingChange(false)
                },
            )
        }
        if (store.phase == AgentStore.Phase.Loaded && store.phaseError != null) {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.agent_refresh_failed), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                Button(onClick = { scope.launch { store.reload() } }) { Text(stringResource(R.string.agent_retry_history)) }
            }
        }
        val showsArchived = ArchivedList.showsEntry(store.archived, store.archivedFailed)
        var showArchived by rememberSaveable { mutableStateOf(false) }
        val openArchived = { showArchived = true }
        if (showArchived) ArchivedSheet(onDismiss = { showArchived = false }) { row ->
            showArchived = false
            nav.navigate("conversation/${android.net.Uri.encode(row.sessionId)}") { launchSingleTop = true }
        }
        PullToRefreshBox(
            isRefreshing = store.isRefreshing && !showInitialLoading,
            onRefresh = store::refresh,
            modifier = Modifier.weight(1f).fillMaxWidth().testTag("chat-history-refresh"),
        ) {
            when {
                showInitialLoading -> {
                    RefreshableHistoryState {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
                            Text(stringResource(R.string.loading_chats), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 12.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                store.phase == AgentStore.Phase.Failed -> {
                    RefreshableHistoryState { EmptyState(
                        icon = Icons.Outlined.WifiOff,
                        title = stringResource(R.string.couldnt_load_chats),
                        body = store.phaseError.orEmpty(),
                        action = stringResource(R.string.try_again),
                        onAction = { scope.launch { store.reload() } },
                    ) }
                }
                // With any task, the list stays, as on iOS.
                store.hasRuntimes == false && store.conversations.isEmpty() && store.search.isEmpty() -> {
                    RefreshableHistoryState { FirstRuntimePrompt() }
                }
                store.conversations.isEmpty() -> {
                    RefreshableHistoryState { EmptyState(
                        icon = Icons.Outlined.ChatBubbleOutline,
                        title = stringResource(if (store.search.isNotEmpty()) R.string.no_matches else R.string.no_chats),
                        body = stringResource(if (store.search.isNotEmpty()) R.string.agent_no_search_matches
                            else if (showComposer) R.string.no_chats_body
                            else R.string.agent_start_task_beside),
                        // A search has no archived rows to offer, as on iOS.
                        footer = if (store.search.isEmpty() && showsArchived) {
                            { ArchivedRow(openArchived, Modifier.padding(top = 16.dp), centered = true) }
                        } else null,
                    ) }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        state = listState,
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(0.dp),
                    ) {
                        items(tree.rows, key = { "history:${it.conversation.sessionId}" }) { row ->
                                    val toggle = {
                                        foldedIds = if (row.conversation.sessionId in foldedIds) foldedIds - row.conversation.sessionId else foldedIds + row.conversation.sessionId
                                        store.saveFoldedThreadIds(account, team?.id, foldedIds.toSet())
                                    }
                                    // Tasks that need the viewer sit above this line, as on Desktop.
                                    if (row.divider) HorizontalDivider(Modifier.padding(vertical = 8.dp).testTag("tasks-attention-divider"), color = MaterialTheme.colorScheme.outlineVariant)
                                    if (row.conversation.isProject) ProjectRow(row, toggle) else
                                    ConversationTreeRow(row,
                                        ConversationNesting.status(row) { store.historyObservation(it)?.label(maxOf(statusClock, RuntimeObservation.now())) },
                                        onWatch = if (store.canWatch(row.conversation)) ({ scope.launch { store.setWatching(row.conversation) } }) else null,
                                        watchBusy = store.isChangingWatch(row.conversation.sessionId),
                                        onUnlink = if (store.canUnlink(row.conversation)) ({ store.clearUnlinkError(); unlinkTarget = row.conversation }) else null,
                                        unlinking = store.unlinkingSessionId == row.conversation.sessionId,
                                        interactions = rowInteractions,
                                        // A Bot goes with its chats, as on Desktop.
                                        onArchive = if (store.canArchiveBot(row.conversation.sessionId)) ({ store.clearRowActionError(); botArchiveTarget = row.conversation.sessionId })
                                            else if (store.canArchive(row.conversation)) ({ store.clearRowActionError(); archiveTarget = row.conversation }) else null,
                                        onSetBot = if (store.canSetBot(row.conversation)) ({
                                            val target = row.conversation
                                            scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
                                                val chat = store.setBot(target, !target.isBot) ?: return@launch
                                                nav.navigate("channel/${android.net.Uri.encode(chat)}") { launchSingleTop = true }
                                            }
                                        }) else null,
                                        onRename = if (store.canRename(row.conversation)) ({ store.clearRowActionError(); renameTarget = row.conversation }) else null,
                                        actionBusy = store.rowActionSessionId != null,
                                        onToggle = toggle,
                                        onClick = { nav.navigate("conversation/${android.net.Uri.encode(row.conversation.sessionId)}") { popUpTo("home"); launchSingleTop = true } },
                                        selected = row.conversation.sessionId == selectedSessionId)
                        }
                        if (store.hasMore) {
                            item(key = "history:more") {
                                TextButton(onClick = { scope.launch { store.loadMore() } }, modifier = Modifier.fillMaxWidth()) {
                                    Text(stringResource(R.string.agent_load_more_tasks))
                                }
                            }
                        }
                        // Last, below Load more: archived rows are not part of the pages above.
                        if (showsArchived) item(key = "tasks:archived") { ArchivedRow(openArchived, Modifier.fillMaxWidth()) }
                    }
                }
            }
        }
        if (showComposer) newChatComposer()
    }
}

/** An empty/error page still dispatches nested scroll without losing viewport centering. */
@Composable
private fun RefreshableHistoryState(content: @Composable () -> Unit) {
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) { content() }
        }
    }
}

/** Cap visual indentation so malformed/deep trees cannot squeeze the title off-screen. */
@Composable
internal fun ConversationTreeRow(row: ConversationNesting.Row, status: String?, onToggle: () -> Unit, onClick: () -> Unit, onUnlink: (() -> Unit)? = null, unlinking: Boolean = false, onWatch: (() -> Unit)? = null, watchBusy: Boolean = false, selected: Boolean = false, interactions: ConversationRowInteractions = remember { ConversationRowInteractions() }, onArchive: (() -> Unit)? = null, actionBusy: Boolean = false, onRename: (() -> Unit)? = null, onSetBot: (() -> Unit)? = null) {
    val depth = row.depth.coerceAtMost(4)
    val levelDescription = stringResource(R.string.agent_sub_agent_level, row.depth)
    Box(Modifier.fillMaxWidth().treeLines(row, MaterialTheme.colorScheme.outlineVariant).semantics {
        stateDescription = levelDescription; this.selected = selected
    }) {
        ConversationRow(row.conversation, status, row.threads, row.folded, onToggle, onClick, onUnlink, unlinking, onWatch, watchBusy, selected, interactions, onArchive, actionBusy, onRename, onSetBot, depth = depth)
    }
}

/** A folder, not a conversation: the whole row folds what it holds. */
@Composable
internal fun ProjectRow(row: ConversationNesting.Row, onToggle: () -> Unit) {
    val foldState = stringResource(if (row.folded) R.string.agent_collapsed else R.string.agent_expanded)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).treeLines(row, MaterialTheme.colorScheme.outlineVariant, mark = TreeGeometry.FOLDER)
            .clickable(onClick = onToggle).semantics { stateDescription = foldState }.testTag("task-project:${row.conversation.sessionId}")
            .padding(top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The folder takes a Task's runtime mark place, so the tree line runs from its centre.
        Spacer(Modifier.width((TreeGeometry.GUTTER + row.depth.coerceAtMost(4) * TreeGeometry.INDENT).dp))
        Box(Modifier.width(TreeGeometry.MARK.dp), contentAlignment = Alignment.Center) {
            Icon(painterResource(if (row.conversation.sessionId == ConversationNesting.NO_PROJECT) R.drawable.task_no_project else R.drawable.task_project),
                contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(TreeGeometry.FOLDER.dp))
        }
        Text(row.conversation.title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 12.dp))
    }
}

/** The list's tree geometry, as iOS `ThreadTree`: a line runs through the centre of each level's mark. */
internal object TreeGeometry {
    /** The state's column before the mark. */
    const val GUTTER = 16
    /** A Task's runtime mark. */
    const val MARK = 40
    /** A project's folder, in the mark's place. */
    const val FOLDER = 18
    const val INDENT = 32
    fun x(level: Int) = GUTTER + level * INDENT + MARK / 2
}

/**
 * Tree lines behind a row: ancestors' branches that continue, this row's turn into its
 * own mark, and a line down from its mark (of [mark] dp) while its children show.
 */
internal fun Modifier.treeLines(row: ConversationNesting.Row, line: androidx.compose.ui.graphics.Color, mark: Int = TreeGeometry.MARK): Modifier = drawWithContent {
    drawContent()
    val depth = row.depth.coerceAtMost(4)
    val rtl = layoutDirection == androidx.compose.ui.unit.LayoutDirection.Rtl
    fun x(level: Int): Float {
        val logical = TreeGeometry.x(level).dp.toPx()
        return if (rtl) size.width - logical else logical
    }
    val mid = size.height / 2
    for (level in 0 until depth) {
        val branch = x(level)
        if (row.trail.getOrNull(level) == true) drawLine(line, Offset(branch, 0f), Offset(branch, size.height), 1.dp.toPx())
        if (level == depth - 1) {
            drawLine(line, Offset(branch, 0f), Offset(branch, mid), 1.dp.toPx())
            // The turn stops short of this row's gutter, as on iOS.
            val endLogical = (TreeGeometry.GUTTER + depth * TreeGeometry.INDENT - 3).dp.toPx()
            drawLine(line, Offset(branch, mid), Offset(if (rtl) size.width - endLogical else endLogical, mid), 1.dp.toPx())
        }
    }
    if (row.threads > 0 && !row.folded) drawLine(line, Offset(x(depth), mid + (mark / 2 + 3).dp.toPx()), Offset(x(depth), size.height), 1.dp.toPx())
}

@Composable
internal fun ConversationRow(conversation: AgentConversation, status: String?, threads: Int = 0, folded: Boolean = false, onToggle: () -> Unit = {}, onClick: () -> Unit, onUnlink: (() -> Unit)? = null, unlinking: Boolean = false, onWatch: (() -> Unit)? = null, watchBusy: Boolean = false, selected: Boolean = false, interactions: ConversationRowInteractions = remember { ConversationRowInteractions() }, onArchive: (() -> Unit)? = null, actionBusy: Boolean = false, onRename: (() -> Unit)? = null, onSetBot: (() -> Unit)? = null, depth: Int = 0) {
    val rename = stringResource(R.string.agent_rename)
    val watch = stringResource(if (conversation.watching == true) R.string.agent_unwatch else R.string.agent_watch)
    val unlink = stringResource(if (unlinking) R.string.agent_unlinking else R.string.agent_unlink)
    val bot = stringResource(if (conversation.isBot) R.string.agent_turn_into_task else R.string.agent_make_bot)
    val archive = stringResource(if (conversation.isArchived) R.string.agent_restore else if (conversation.isBot) R.string.agent_archive_bot else R.string.agent_archive)
    val actions = buildList {
        if (onRename != null) add(ConversationRowAction("rename", rename, Icons.Outlined.Edit, !actionBusy, onRename))
        if (onWatch != null) add(ConversationRowAction("watch", watch,
            if (conversation.watching == true) Icons.Outlined.NotificationsOff else Icons.Outlined.Notifications, !watchBusy && !actionBusy, onWatch))
        if (onUnlink != null) add(ConversationRowAction("unlink", unlink, Icons.Outlined.LinkOff, !unlinking && !actionBusy, onUnlink))
        // iOS's "Make this a Bot" and "Turn into a Task", beside Archive as there.
        if (onSetBot != null) add(ConversationRowAction("bot", bot,
            if (conversation.isBot) Icons.Outlined.PersonRemove else Icons.Outlined.SmartToy, !actionBusy, onSetBot))
        if (onArchive != null) add(ConversationRowAction("archive", archive,
            if (conversation.isArchived) Icons.Outlined.Unarchive else Icons.Outlined.Archive, !actionBusy, onArchive))
    }
    ConversationRowActions(conversation.sessionId, actions, interactions, onClick) { surface, more ->
        Surface(
            modifier = Modifier.fillMaxWidth().then(surface),
            color = if (selected) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f) else MaterialTheme.colorScheme.surface,
            shape = MaterialTheme.shapes.small,
        ) {
            Row(
                Modifier.padding(end = 4.dp, top = 12.dp, bottom = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // As on iOS: the status sits in a gutter before the runtime mark, never a face.
                Box(Modifier.width(16.dp), contentAlignment = Alignment.Center) {
                    if (status == "Running") {
                        CircularProgressIndicator(Modifier.size(10.dp).semantics { stateDescription = status }, strokeWidth = 1.5.dp)
                    } else if (status != null && status != "Unread") {
                        Box(Modifier.size(8.dp).background(MaterialTheme.colorScheme.tertiary, CircleShape).semantics { stateDescription = status })
                    } else if (status == "Unread" || HistoryStatus.unread(conversation)) {
                        val unread = stringResource(R.string.agent_unread_reply)
                        Box(Modifier.size(8.dp).background(MaterialTheme.colorScheme.onSurface, CircleShape).semantics { stateDescription = unread })
                    }
                }
                // A thread indents after the gutter, so every state stays at the list's edge, as on iOS.
                if (depth > 0) Spacer(Modifier.width((depth * TreeGeometry.INDENT).dp))
                Box(Modifier.size(40.dp).background(MaterialTheme.colorScheme.surfaceContainer, CircleShape), contentAlignment = Alignment.Center) {
                    RuntimeMark(conversation.agentRuntime, 20.dp)
                }
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(conversation.displayTitle, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(meta(conversation, status?.takeUnless { it == "Unread" }), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.52f), maxLines = if (androidx.compose.ui.platform.LocalDensity.current.fontScale > 1.3f) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
                }
                if (threads > 0) {
                    val foldState = stringResource(if (folded) R.string.agent_collapsed else R.string.agent_expanded)
                    TextButton(onClick = onToggle, colors = androidx.compose.material3.ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant), modifier = Modifier.semantics {
                        stateDescription = foldState
                    }) {
                        Text("$threads")
                        Icon(if (folded) Icons.Outlined.ExpandMore else Icons.Outlined.ExpandLess,
                            contentDescription = pluralStringResource(if (folded) R.plurals.agent_show_sub_agents else R.plurals.agent_hide_sub_agents, threads, threads))
                    }
                }
                Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.28f))
                if (conversation.isArchived) {
                    Icon(Icons.Outlined.Archive, contentDescription = stringResource(R.string.agent_archived), tint = MaterialTheme.colorScheme.outline, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

/** Android adds an explicit confirmation; iOS performs the context-menu action directly. */
@Composable
internal fun UnlinkConfirmation(target: AgentConversation, busy: Boolean, error: String?, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(R.string.agent_unlink_task_title)) },
        text = { Column {
            Text(stringResource(R.string.agent_unlink_task_body, target.displayTitle))
            if (error != null) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 12.dp))
        } },
        confirmButton = { TextButton(onClick = onConfirm, enabled = !busy) { Text(stringResource(if (busy) R.string.agent_unlinking else R.string.agent_unlink)) } },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
    )
}

private fun meta(conversation: AgentConversation, status: String?): String {
    val parts = mutableListOf(status ?: HistoryTime.format(conversation.lastActiveAt))
    conversation.activitySource?.origin?.takeIf { it != "nuphos" && it != "unknown" }?.let {
        parts += it.replaceFirstChar { c -> c.uppercase() }
    }
    parts += ai.nuphos.android.model.RuntimeIdentity.detail(conversation.agentRuntime, conversation.runtimeLabel)
    return parts.joinToString(" · ")
}

@Composable
fun EmptyState(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    body: String,
    action: String? = null,
    onAction: (() -> Unit)? = null,
    footer: (@Composable () -> Unit)? = null,
) {
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(40.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(16.dp))
        // Centred like the icon, so copy that wraps to two lines does not fall back to start alignment.
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp))
        if (action != null && onAction != null) {
            Button(onClick = onAction, modifier = Modifier.padding(top = 16.dp)) { Text(action) }
        }
        footer?.invoke()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewChatComposer(nav: NavHostController) {
    ai.nuphos.android.ui.chat.NewTaskLauncher(nav)
}

/** The "Choose runtime" picker for [selection] in the current workspace, as New Task and New Bot ask for it. */
@Composable
internal fun rememberRuntimeChoice(selection: ai.nuphos.android.session.RuntimeSelections.Selection?): ai.nuphos.android.session.RuntimeSetupStore? {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val auth = ai.nuphos.android.ui.LocalAuthSession.current
    val account = auth.user?.id
    val team = store.selectedTeam
    val revision = store.workspaceRevision
    val consentRevision = ai.nuphos.android.session.AiAccess.revision
    val authGeneration = auth.generation
    return remember(account, team, revision, consentRevision, authGeneration, selection) {
        if (team != null && selection != null && auth.token != null) ai.nuphos.android.session.RuntimeSetupStore(
            ai.nuphos.android.data.AgentRuntimeApi(auth.token!!, team.id), scope,
            { auth.generation == authGeneration && auth.user?.id == account && auth.aiAllowed &&
                ai.nuphos.android.session.AiAccess.revision == consentRevision && store.workspaceRevision == revision && store.selectedTeam == team },
            { store.selectedTeam == team && store.selectedTeam?.isAdministrator == true }, selection,
            { if (auth.generation == authGeneration && auth.user?.id == account) auth.signOut(ai.nuphos.android.data.NuphosApi.Failure.Unauthorized.message) }) else null
    }
}

/** [RuntimeSetupSheet] with the workspace's quotas and computers, for a sheet that doesn't already read them. */
@Composable
internal fun RuntimeChoiceSheet(setup: ai.nuphos.android.session.RuntimeSetupStore, onDismiss: () -> Unit) {
    val auth = ai.nuphos.android.ui.LocalAuthSession.current
    val team = LocalAgentStore.current.selectedTeam?.id
    RuntimeSetupSheet(setup, onDismiss, quotas = rememberRuntimeQuotas(auth.token, team), devices = rememberRuntimeDevices(auth.token, team))
}

@Composable
fun NewTaskComposer(
    nav: NavHostController,
    bottomPadding: Dp,
    onSubmitted: () -> Unit,
    sendRequest: ai.nuphos.android.ui.chat.SendRequest? = null,
) {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val auth = ai.nuphos.android.ui.LocalAuthSession.current
    val account = auth.user?.id
    val team = store.selectedTeam
    val revision = store.workspaceRevision
    val consentRevision = ai.nuphos.android.session.AiAccess.revision
    val authGeneration = auth.generation
    val selection = remember(account, team?.id, authGeneration, consentRevision) {
        if (account != null && team != null && auth.aiAllowed) auth.runtimeSelections.bind(account, team.id) else null
    }
    val quotas = rememberRuntimeQuotas(auth.token, team?.id)
    val runtimeDevices = rememberRuntimeDevices(auth.token, team?.id)
    var setupVisible by remember { mutableStateOf(false) }
    val setup = rememberRuntimeChoice(selection)
    LaunchedEffect(setup) { setupVisible = false }
    if (setupVisible && setup != null && setup.isSourceCurrent()) RuntimeSetupSheet(setup, { setupVisible = false }, quotas = quotas, devices = runtimeDevices)

    // The notice opens the picker itself, since the chip it refers to
    // sits in the composer at the bottom of the page.
    if (selection?.reselectionRequired == true) TextButton(onClick = { setupVisible = true }, enabled = setup != null && auth.aiAllowed, modifier = Modifier.padding(horizontal = 4.dp)) {
        Text(stringResource(R.string.agent_select_runtime_before_start))
    }
    val draftAuth = ai.nuphos.android.ui.LocalAuthSession.current
    val draftAccount = draftAuth.user?.id
    val draftTeam = store.selectedTeam?.id
    val draft = remember(draftAccount, draftTeam, draftAuth.generation, ai.nuphos.android.session.AiAccess.revision) {
        draftAccount?.let { draftAuth.composerDrafts.bind(it, draftTeam, ai.nuphos.android.session.ComposerDrafts.Destination.NewChat, ai.nuphos.android.session.AiAccess.bind(draftAuth.token.orEmpty())) }
    }
    val modelSettings = remember(store, selection, selection?.selected, store.workspaceRevision) { store.bindNewModelSettings(selection) }
    LaunchedEffect(modelSettings) { modelSettings?.refresh() }
    ChatComposer(
        autoFocus = true,
        bottomPadding = bottomPadding,
        modelSettings = modelSettings,
        mentions = draftTeam?.let { team ->
            remember(store, team) {
                ai.nuphos.android.ui.chat.SessionMentionSource(team) {
                    store.mentionableSessions(team)
                }
            }
        },
        devices = draftTeam?.let { team ->
            remember(store, team, store.workspaceRevision) {
                ai.nuphos.android.ui.chat.DeviceMentionSource(team,
                    load = { store.mentionableComputers(team) },
                    pick = { device ->
                        if (store.selectedTeam?.id != team || !draftAuth.aiAllowed) false
                        else ai.nuphos.android.ui.chat.DeviceMention.select(store.credentialSelection, device)?.let {
                            store.updateCredentialSelection(it)
                            true
                        } ?: false
                    },
                )
            }
        },
        draft = draft,
        draftingEnabled = draft != null && draftAuth.aiAllowed && store.selectedTeam != null,
        canSubmit = store.credentialsReady && modelSettings?.canStart != false,
        isStreaming = false,
        onSend = { submission ->
            val session = store.newSession(selection) ?: return@ChatComposer false
            store.pendingPrompt = submission
            onSubmitted()
            nav.navigate("conversation/${session.sessionId}?fresh=true")
            true
        },
        showControls = true,
        agentQuota = selection?.selectedId?.let { quotas[it] },
        agent = selection,
        agentEnabled = setup != null && auth.aiAllowed,
        onChooseAgent = { setupVisible = true },
        sendRequest = sendRequest,
    )
}

/** Loads the next page once one of the last few loaded rows is on screen. */
internal fun shouldLoadMore(visibleKeys: List<Any>, sessionIds: List<String>): Boolean {
    if (sessionIds.isEmpty()) return false
    return sessionIds.takeLast(3).any { "history:$it" in visibleKeys }
}
