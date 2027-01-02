package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosPullBox
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.R
import ai.nuphos.android.ui.components.PageEmptyState
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosRadius
import ai.nuphos.android.ui.theme.isLargeText
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.material3.ButtonDefaults
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.saveable.rememberSaveable
import ai.nuphos.android.session.ConversationNesting
import ai.nuphos.android.session.ArchivedList
import androidx.compose.ui.semantics.Role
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
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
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
import androidx.compose.material.icons.outlined.WifiOff
import ai.nuphos.android.ui.components.RuntimeMark
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.Composable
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
import ai.nuphos.android.session.HistoryStatus
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ChatComposer
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgentPage(
    nav: NavHostController,
    selectedSessionId: String? = null,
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
    val listedConversations = remember(store.conversations, store.bots) { store.listedConversations }
    val rowInteractions = remember(store, revision, consentRevision, authGeneration, team?.id) { ConversationRowInteractions() }
    val rowOrder = listedConversations.map { it.sessionId to it.parentSessionId }
    LaunchedEffect(rowOrder) { rowInteractions.dismiss() }
    LaunchedEffect(listState.isScrollInProgress) { if (listState.isScrollInProgress) rowInteractions.dismiss() }
    var archiveTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<AgentConversation?>(null) }
    var renameTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<AgentConversation?>(null) }
    if (archiveTarget == null && renameTarget == null) RowActionErrorDialog(store)
    archiveTarget?.takeIf { store.canArchive(it) }?.let { target ->
        val busy = store.rowActionSessionId != null
        NuphosAlertDialog(onDismissRequest = { if (!busy) { archiveTarget = null; store.clearRowActionError() } },
            title = { Text(stringResource(if (target.isArchived) R.string.agent_restore_task_title else R.string.agent_archive_task_title)) },
            text = { Column {
                Text(stringResource(if (target.isArchived) R.string.agent_restore_task_body else R.string.agent_archive_task_body))
                store.rowActionError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            } },
            confirmButton = { NuphosDialogButton(enabled = !busy, onClick = { scope.launch {
                store.archive(target, !target.isArchived)
                if (store.rowActionError == null) archiveTarget = null
            } }) { Text(stringResource(if (busy) R.string.agent_saving else if (target.isArchived) R.string.agent_restore else R.string.agent_archive)) } },
            dismissButton = { NuphosDialogButton(enabled = !busy, onClick = { archiveTarget = null; store.clearRowActionError() }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    renameTarget?.takeIf { store.canRename(it) }?.let { target -> RenameConversationDialog(store, target) { renameTarget = null } }

    var unlinkTarget by remember(store, revision, consentRevision, authGeneration) { mutableStateOf<AgentConversation?>(null) }
    WatchErrorDialog(store)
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
    LaunchedEffect(store, store.historyRevision, listedConversations, statusClock) {
        val now = RuntimeObservation.now()
        val expiry = listedConversations.mapNotNull { store.historyObservation(it)?.runtime?.observedAt?.plus(12.0) }.filter { it > now }.minOrNull()
        if (expiry != null) { delay(((expiry - now) * 1000).toLong() + 1); statusClock = RuntimeObservation.now() }
    }
    val newTaskRequest = ai.nuphos.android.ui.chat.LocalNewTaskRequest.current
    val latestNewTaskRequest by rememberUpdatedState(newTaskRequest)
    var openLocalNewTask by rememberSaveable(account, team?.id) { mutableStateOf(false) }
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication
    val shared by app.incomingShares.state.collectAsState()
    LaunchedEffect(shared?.id, shared?.destination) {
        if (shared?.destination?.destination == ai.nuphos.android.session.ComposerDrafts.Destination.NewChat) {
            latestNewTaskRequest?.invoke() ?: run { openLocalNewTask = true }
        }
    }
    LaunchedEffect(newTaskRequest != null, openLocalNewTask) {
        if (newTaskRequest != null && openLocalNewTask) {
            newTaskRequest.invoke()
            openLocalNewTask = false
        }
    }
    if (openLocalNewTask && newTaskRequest == null) {
        ai.nuphos.android.ui.chat.NewTaskSheet(nav) { openLocalNewTask = false }
    }

    var foldedIds by rememberSaveable(account, team?.id) { mutableStateOf(store.foldedThreadIds(account, team?.id).toList()) }
    val showInitialLoading = store.phase == AgentStore.Phase.Loading || store.phase == AgentStore.Phase.Idle
    // When page 1 contains only hidden Bots/Bot-dispatched threads (#6551), keep loading pages while
    // `hasMore` is true so human Tasks on later pages are not hidden behind a false empty state.
    // An attempt only counts for the list it was made on: a reload starts that list again.
    var autoLoadAttemptedCount by remember(store, team?.id, revision, store.loadGeneration) { mutableStateOf<Int?>(null) }
    val needsMoreForEmptyList =
        store.phase == AgentStore.Phase.Loaded &&
            listedConversations.isEmpty() &&
            store.hasMore
    val autoLoadingMore =
        needsMoreForEmptyList &&
            !store.isRefreshing &&
            (store.isReloading || store.isLoadingMore || autoLoadAttemptedCount != store.conversations.size)
    LaunchedEffect(store, team?.id, revision, store.loadGeneration, needsMoreForEmptyList, store.isRefreshing, store.isReloading, store.conversations.size) {
        if (needsMoreForEmptyList && !store.isRefreshing && !store.isReloading && autoLoadAttemptedCount != store.conversations.size) {
            autoLoadAttemptedCount = store.conversations.size
            store.loadMore()
        }
    }
    val noProject = stringResource(R.string.agent_no_project)
    val tree = remember(listedConversations, foldedIds, account, noProject) {
        ConversationNesting.nest(
            ConversationNesting.withProjects(listedConversations, noProject),
            foldedIds.toSet(),
            account,
            groupSections = false,
            attention = { it.isWaiting || HistoryStatus.unread(it) },
        )
    }
    LaunchedEffect(tree.rows.map { Triple(it.conversation.sessionId, it.depth, it.section) }) { rowInteractions.dismiss() }
    // The collector outlives the composition that started it until the next one is applied, and the list can
    // be measured in between. Judge the flag and the list from the same composition (#9076).
    val hasMore = store.hasMore
    LaunchedEffect(listState, hasMore, listedConversations) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.map { it.key } }
            .collect { keys ->
                // Source tail IDs may be folded or move in tree order; the explicit footer remains available.
                if (hasMore && shouldLoadMore(keys, listedConversations.map { it.sessionId })) {
                    store.loadMore()
                }
            }
    }

    val chrome = LocalNuphosChromeInsets.current
    Column(Modifier.fillMaxSize().dismissRowActionsOnOutsidePress(rowInteractions)) {
        val refreshFailed = store.phase == AgentStore.Phase.Loaded && store.phaseError != null
        if (refreshFailed) {
            // Home's floating top bar is drawn over the page, so the row starts below it.
            Row(Modifier.padding(start = 16.dp, end = 16.dp, top = chrome.calculateTopPadding()), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.agent_refresh_failed), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                NuphosFilledButton(onClick = { scope.launch { store.reload() } }) { Text(stringResource(R.string.agent_retry_history)) }
            }
        }
        val showsArchived = ArchivedList.showsEntry(store.archived, store.archivedFailed)
        var showArchived by rememberSaveable { mutableStateOf(false) }
        val openArchived = { showArchived = true }
        if (showArchived) ArchivedSheet(onDismiss = { showArchived = false }) { row ->
            showArchived = false
            nav.navigate("conversation/${android.net.Uri.encode(row.sessionId)}") { launchSingleTop = true }
        }
        // As iOS's `.refreshable`: the spinner shows only for a pull. The store's own refresh as the page
        // opens (and on resume) runs quietly, so the page does not open on a refresh animation.
        var pulled by remember(store) { mutableStateOf(false) }
        LaunchedEffect(store.isRefreshing) { if (!store.isRefreshing) pulled = false }
        // Below the row, the list and its spinner start right under it: the row already took the bar's height.
        CompositionLocalProvider(LocalNuphosChromeInsets provides if (refreshFailed) PaddingValues(bottom = chrome.calculateBottomPadding()) else chrome) {
        NuphosPullBox(
            isRefreshing = pulled && store.isRefreshing && !showInitialLoading,
            onRefresh = { store.refresh(); pulled = store.isRefreshing },
            modifier = Modifier.weight(1f).fillMaxWidth().testTag("chat-history-refresh"),
        ) {
            when {
                showInitialLoading || autoLoadingMore -> {
                    RefreshableHistoryState {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            NuphosSpinner(Modifier.size(24.dp), color = LocalMuted.current)
                            Text(
                                stringResource(R.string.loading_chats),
                                style = IosText.subheadline,
                                modifier = Modifier.padding(top = 12.dp),
                                color = LocalMuted.current,
                            )
                        }
                    }
                }
                store.phase == AgentStore.Phase.Failed -> {
                    RefreshableHistoryState {
                        Column(
                            Modifier.widthIn(max = 400.dp).padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Icon(Icons.Outlined.WifiOff, contentDescription = null, modifier = Modifier.size(32.dp), tint = LocalMuted.current)
                            Text(
                                stringResource(R.string.couldnt_load_chats),
                                style = IosText.title2Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center,
                            )
                            val errorText = store.phaseError.orEmpty()
                            if (errorText.isNotEmpty()) {
                                Text(
                                    errorText,
                                    style = IosText.subheadline,
                                    color = LocalMuted.current,
                                    textAlign = TextAlign.Center,
                                )
                            }
                            NuphosFilledButton(
                                onClick = { scope.launch { store.reload() } },
                                modifier = Modifier.padding(top = 4.dp).heightIn(min = 48.dp),
                                shape = NuphosRadius.button,
                                contentPadding = PaddingValues(horizontal = 16.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = MaterialTheme.colorScheme.primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary,
                                ),
                            ) {
                                Text(stringResource(R.string.try_again), style = IosText.callout, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
                // More pages remain after filtering out Bots/Bot-dispatched rows, and auto-loading stopped (e.g. error):
                // offer a manual Load more action instead of showing a false empty state.
                needsMoreForEmptyList -> {
                    RefreshableHistoryState {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            NuphosTextButton(
                                onClick = {
                                    autoLoadAttemptedCount = null
                                    scope.launch { store.loadMore() }
                                },
                                modifier = Modifier.testTag("tasks-load-more-empty"),
                            ) {
                                Text(stringResource(R.string.agent_load_more_tasks))
                            }
                            if (showsArchived) ArchivedRow(openArchived, centered = true)
                        }
                    }
                }
                // With any task, the list stays, as on iOS.
                store.hasRuntimes == false && listedConversations.isEmpty() -> {
                    RefreshableHistoryState { FirstRuntimePrompt() }
                }
                listedConversations.isEmpty() -> {
                    RefreshableHistoryState {
                        PageEmptyState(
                            icon = R.drawable.home_tab_tasks,
                            title = stringResource(R.string.no_chats),
                            message = stringResource(R.string.no_chats_body),
                            tag = "tasks.empty",
                            actions = if (showsArchived) {
                                { ArchivedRow(openArchived, centered = true) }
                            } else null,
                        )
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface).testTag("tasks-list"),
                        state = listState,
                        contentPadding = LocalNuphosChromeInsets.current,
                        verticalArrangement = Arrangement.spacedBy(0.dp),
                    ) {
                        items(tree.rows, key = { "history:${it.conversation.sessionId}" }) { row ->
                            val toggle = {
                                foldedIds = if (row.conversation.sessionId in foldedIds) foldedIds - row.conversation.sessionId else foldedIds + row.conversation.sessionId
                                store.saveFoldedThreadIds(account, team?.id, foldedIds.toSet())
                            }
                            if (row.conversation.isProject) {
                                ProjectRow(row, toggle)
                            } else {
                                val clock = maxOf(statusClock, RuntimeObservation.now())
                                val shownStatus = ConversationNesting.status(row) { store.historyObservation(it)?.label(clock) }
                                val ownStatus = if (row.conversation.isWaiting) HistoryStatus.Indicator.Waiting else store.historyObservation(row.conversation)?.label(clock)
                                ConversationTreeRow(
                                    row = row,
                                    status = shownStatus,
                                    ownStatus = ownStatus,
                                    onWatch = if (store.canWatch(row.conversation)) ({ scope.launch { store.setWatching(row.conversation) } }) else null,
                                    watchBusy = store.isChangingWatch(row.conversation.sessionId),
                                    onUnlink = if (store.canUnlink(row.conversation)) ({ store.clearUnlinkError(); unlinkTarget = row.conversation }) else null,
                                    unlinking = store.unlinkingSessionId == row.conversation.sessionId,
                                    interactions = rowInteractions,
                                    onArchive = if (store.canArchive(row.conversation)) ({ store.clearRowActionError(); archiveTarget = row.conversation }) else null,
                                    onSetBot = if (store.canSetBot(row.conversation)) ({
                                        val target = row.conversation
                                        scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
                                            val chat = store.setBot(target, true) ?: return@launch
                                            nav.navigate("channel/${android.net.Uri.encode(chat)}") { launchSingleTop = true }
                                        }
                                    }) else null,
                                    onRename = if (store.canRename(row.conversation)) ({ store.clearRowActionError(); renameTarget = row.conversation }) else null,
                                    actionBusy = store.rowActionSessionId != null,
                                    onToggle = toggle,
                                    onClick = { nav.navigate("conversation/${android.net.Uri.encode(row.conversation.sessionId)}") { popUpTo("home"); launchSingleTop = true } },
                                    selected = row.conversation.sessionId == selectedSessionId,
                                )
                            }
                        }
                        if (store.hasMore) {
                            item(key = "history:more") {
                                NuphosTextButton(onClick = { scope.launch { store.loadMore() } }, modifier = Modifier.fillMaxWidth()) {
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
        }
    }
}

/** An empty/error page still dispatches nested scroll without losing viewport centering. */
@Composable
private fun RefreshableHistoryState(content: @Composable () -> Unit) {
    LazyColumn(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background), contentPadding = LocalNuphosChromeInsets.current) {
        item {
            Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) { content() }
        }
    }
}

/** Cap visual indentation so malformed/deep trees cannot squeeze the title off-screen. */
@Composable
internal fun ConversationTreeRow(
    row: ConversationNesting.Row,
    status: HistoryStatus.Indicator?,
    onToggle: () -> Unit,
    onClick: () -> Unit,
    onUnlink: (() -> Unit)? = null,
    unlinking: Boolean = false,
    onWatch: (() -> Unit)? = null,
    watchBusy: Boolean = false,
    selected: Boolean = false,
    interactions: ConversationRowInteractions = remember { ConversationRowInteractions() },
    onArchive: (() -> Unit)? = null,
    actionBusy: Boolean = false,
    onRename: (() -> Unit)? = null,
    onSetBot: (() -> Unit)? = null,
    ownStatus: HistoryStatus.Indicator? = status,
) {
    val depth = row.depth.coerceAtMost(4)
    val levelDescription = stringResource(R.string.agent_sub_agent_level, row.depth)
    Box(Modifier.fillMaxWidth().semantics {
        stateDescription = levelDescription; this.selected = selected
    }) {
        ConversationRow(
            conversation = row.conversation,
            status = status,
            threads = row.threads,
            folded = row.folded,
            onToggle = onToggle,
            onClick = onClick,
            onUnlink = onUnlink,
            unlinking = unlinking,
            onWatch = onWatch,
            watchBusy = watchBusy,
            selected = selected,
            interactions = interactions,
            onArchive = onArchive,
            actionBusy = actionBusy,
            onRename = onRename,
            onSetBot = onSetBot,
            depth = depth,
            ownStatus = ownStatus,
            treeRow = row,
        )
    }
}

/** A folder, not a conversation: the whole row folds what it holds. */
@Composable
internal fun ProjectRow(row: ConversationNesting.Row, onToggle: () -> Unit) {
    val foldState = stringResource(if (row.folded) R.string.agent_collapsed else R.string.agent_expanded)
    val muted = LocalMuted.current
    Row(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .treeLines(row, muted.copy(alpha = 0.4f), mark = TreeGeometry.FOLDER.toFloat())
            .clickable(onClick = onToggle)
            .semantics { stateDescription = foldState }
            .testTag("task-project:${row.conversation.sessionId}")
            .heightIn(min = TreeGeometry.ROW_HEIGHT.dp)
            .padding(end = TreeGeometry.TRAILING_INSET.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The folder takes a Task's runtime mark place, so the tree line runs from its centre.
        Spacer(Modifier.width((TreeGeometry.GUTTER + row.depth.coerceAtMost(4) * TreeGeometry.INDENT).dp))
        Box(Modifier.width(TreeGeometry.MARK.dp), contentAlignment = Alignment.Center) {
            Icon(
                painterResource(if (row.conversation.sessionId == ConversationNesting.NO_PROJECT) R.drawable.task_no_project else R.drawable.task_project),
                contentDescription = null,
                tint = muted,
                modifier = Modifier.size(TreeGeometry.FOLDER.dp),
            )
        }
        Text(
            row.conversation.title,
            style = IosText.footnote,
            fontWeight = FontWeight.Medium,
            color = muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = TreeGeometry.AVATAR_TEXT_SPACING.dp),
        )
    }
}

/** The list's geometry, matching iOS `ListRowMetrics` and `ThreadTree`: a line runs through the centre of each level's mark. */
internal object TreeGeometry {
    const val GUTTER = 16
    const val MARK = 18
    const val AVATAR_TEXT_SPACING = 10
    const val ROW_HEIGHT = 56
    const val STATUS_DOT = 7f
    const val FOLDER = 16
    const val INDENT = 20
    const val CORNER = 6f
    const val TRAILING_INSET = 16
    fun x(level: Int): Float = GUTTER + level * INDENT + MARK / 2f
}

/**
 * Tree lines behind a row: ancestors' branches that continue, this row's rounded turn into its
 * own mark, and a line down from its mark (of [mark] dp) while its children show.
 */
internal fun Modifier.treeLines(
    row: ConversationNesting.Row,
    line: androidx.compose.ui.graphics.Color,
    mark: Float = TreeGeometry.MARK.toFloat(),
): Modifier = drawBehind {
    val depth = row.depth.coerceAtMost(4)
    val rtl = layoutDirection == androidx.compose.ui.unit.LayoutDirection.Rtl
    val dir = if (rtl) -1f else 1f
    fun x(level: Int): Float {
        val logical = TreeGeometry.x(level).dp.toPx()
        return if (rtl) size.width - logical else logical
    }
    val mid = size.height / 2f
    val corner = TreeGeometry.CORNER.dp.toPx()
    val stroke = Stroke(width = 1.dp.toPx())
    val path = Path()
    for (level in 0 until depth) {
        val branch = x(level)
        if (row.trail.getOrNull(level) == true) {
            path.moveTo(branch, 0f)
            path.lineTo(branch, size.height)
        }
        if (level == depth - 1) {
            val endLogical = (TreeGeometry.GUTTER + depth * TreeGeometry.INDENT - 3).dp.toPx()
            val endX = if (rtl) size.width - endLogical else endLogical
            path.moveTo(branch, 0f)
            path.lineTo(branch, mid - corner)
            path.quadraticTo(branch, mid, branch + dir * corner, mid)
            path.lineTo(endX, mid)
        }
    }
    if (row.threads > 0 && !row.folded) {
        val dropX = x(depth)
        path.moveTo(dropX, mid + (mark / 2f + 3f).dp.toPx())
        path.lineTo(dropX, size.height)
    }
    if (!path.isEmpty) drawPath(path, color = line, style = stroke)
}

@Composable
internal fun ConversationRow(
    conversation: AgentConversation,
    status: HistoryStatus.Indicator?,
    threads: Int = 0,
    folded: Boolean = false,
    onToggle: () -> Unit = {},
    onClick: () -> Unit,
    onUnlink: (() -> Unit)? = null,
    unlinking: Boolean = false,
    onWatch: (() -> Unit)? = null,
    watchBusy: Boolean = false,
    selected: Boolean = false,
    interactions: ConversationRowInteractions = remember { ConversationRowInteractions() },
    onArchive: (() -> Unit)? = null,
    actionBusy: Boolean = false,
    onRename: (() -> Unit)? = null,
    onSetBot: (() -> Unit)? = null,
    depth: Int = 0,
    ownStatus: HistoryStatus.Indicator? = status,
    treeRow: ConversationNesting.Row? = null,
) {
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
    val heading = MaterialTheme.colorScheme.onSurface
    val muted = LocalMuted.current
    val surfaceColor = MaterialTheme.colorScheme.surface
    val rowBackground = if (selected) muted.copy(alpha = 0.12f).compositeOver(surfaceColor) else surfaceColor
    val needsInput = stringResource(R.string.agent_needs_your_input)
    val runningLabel = stringResource(R.string.convtext_status_running)
    val pausedLabel = stringResource(R.string.convtext_status_paused)
    val backgroundDesc = stringResource(R.string.agent_background_task_running)
    val unreadDesc = stringResource(R.string.agent_unread_reply)
    val shownStatus = status ?: if (conversation.isWaiting) HistoryStatus.Indicator.Waiting else null
    val detailStatus = (ownStatus?.takeUnless { it == HistoryStatus.Indicator.Unread } ?: if (conversation.isWaiting) HistoryStatus.Indicator.Waiting else null)
        ?.words?.let { stringResource(it) }
    ConversationRowActions(conversation.sessionId, actions, interactions, onClick) { surface, _ ->
        Row(
            Modifier
                .fillMaxWidth()
                .then(surface)
                .background(rowBackground)
                .then(if (treeRow != null) Modifier.treeLines(treeRow, muted.copy(alpha = 0.4f)) else Modifier)
                .heightIn(min = TreeGeometry.ROW_HEIGHT.dp)
                .padding(
                    start = (TreeGeometry.GUTTER + depth.coerceAtMost(4) * TreeGeometry.INDENT).dp,
                    end = TreeGeometry.TRAILING_INSET.dp,
                    top = 4.dp,
                    bottom = 4.dp,
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(TreeGeometry.AVATAR_TEXT_SPACING.dp),
        ) {
            Box(
                Modifier.size(TreeGeometry.MARK.dp)
                    .alpha(if (conversation.owner?.deactivated == true) 0.5f else 1f)
                    .semantics { contentDescription = meta(conversation, detailStatus) }
                    .testTag("task-avatar:${conversation.sessionId}"),
                contentAlignment = Alignment.Center,
            ) {
                RuntimeMark(conversation.agentRuntime, TreeGeometry.MARK.dp)
            }
            Text(
                conversation.displayTitle,
                Modifier.weight(1f).testTag("task-title:${conversation.sessionId}"),
                style = IosText.callout,
                fontWeight = FontWeight.Medium,
                color = heading,
                maxLines = if (isLargeText) Int.MAX_VALUE else 1,
                overflow = TextOverflow.Ellipsis,
            )
            when {
                shownStatus == HistoryStatus.Indicator.Waiting -> Icon(
                    painterResource(R.drawable.task_circle_help),
                    contentDescription = needsInput,
                    tint = heading,
                    modifier = Modifier.size(15.dp).testTag("task-waiting:${conversation.sessionId}"),
                )
                shownStatus == HistoryStatus.Indicator.Running -> NuphosSpinner(
                    Modifier.size(14.dp).semantics { stateDescription = runningLabel },
                    color = heading,
                )
                shownStatus == HistoryStatus.Indicator.Paused -> Icon(
                    painterResource(R.drawable.task_circle_alert),
                    contentDescription = pausedLabel,
                    tint = muted,
                    modifier = Modifier.size(14.dp).testTag("task-paused:${conversation.sessionId}"),
                )
                shownStatus == HistoryStatus.Indicator.Background -> Icon(
                    painterResource(R.drawable.task_no_project),
                    contentDescription = backgroundDesc,
                    tint = muted,
                    modifier = Modifier.size(13.dp),
                )
                shownStatus == HistoryStatus.Indicator.Unread || HistoryStatus.unread(conversation) -> Box(
                    Modifier.size(TreeGeometry.STATUS_DOT.dp)
                        .clip(CircleShape)
                        .background(heading)
                        .semantics { stateDescription = unreadDesc }
                        .testTag("task-dot:${conversation.sessionId}"),
                )
            }
            if (threads > 0) {
                val foldState = stringResource(if (folded) R.string.agent_collapsed else R.string.agent_expanded)
                val description = pluralStringResource(
                    if (folded) R.plurals.agent_show_sub_agents else R.plurals.agent_hide_sub_agents,
                    threads,
                    threads,
                )
                Row(
                    Modifier.clickable(role = Role.Button, onClick = onToggle)
                        .widthIn(min = 48.dp).heightIn(min = 48.dp)
                        .semantics { stateDescription = foldState }
                        .testTag("task-threads:${conversation.sessionId}"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                ) {
                    Text(
                        "$threads",
                        style = IosText.footnote.copy(fontWeight = FontWeight.Medium, fontFeatureSettings = "tnum"),
                        color = muted,
                        maxLines = 1,
                    )
                    Icon(
                        painterResource(if (folded) R.drawable.home_toolbar_chevron_down else R.drawable.task_chevron_up),
                        contentDescription = description,
                        tint = muted,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
            if (conversation.isArchived) {
                Icon(
                    Icons.Outlined.Archive,
                    contentDescription = stringResource(R.string.agent_archived),
                    tint = MaterialTheme.colorScheme.outline,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}

/** A row action that failed, with a way to read the list again. Shared by the Tasks and Bots pages. */
@Composable
internal fun RowActionErrorDialog(store: AgentStore) {
    val scope = rememberCoroutineScope()
    if (store.rowActionError != null) NuphosAlertDialog(
        onDismissRequest = { store.clearRowActionError() }, title = { Text(stringResource(R.string.agent_action_failed)) },
        text = { Text(store.rowActionError.orEmpty()) },
        confirmButton = { NuphosDialogButton(onClick = { store.clearRowActionError(); scope.launch { store.reload() } }) { Text(stringResource(R.string.agent_refresh)) } },
    )
}

@Composable
internal fun WatchErrorDialog(store: AgentStore) {
    val scope = rememberCoroutineScope()
    if (store.watchError != null) NuphosAlertDialog(onDismissRequest = { store.clearWatchError() },
        title = { Text(stringResource(R.string.agent_watch_failed)) }, text = { Text(store.watchError.orEmpty()) },
        confirmButton = { NuphosDialogButton(onClick = { store.clearWatchError(); scope.launch { store.refreshWatchState() } }) { Text(stringResource(R.string.agent_refresh)) } })
}

/** iOS's Rename alert: one title field, saved only when it holds 1 to 120 characters. */
@Composable
internal fun RenameConversationDialog(store: AgentStore, target: AgentConversation, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var title by remember(target.sessionId) { mutableStateOf(target.displayTitle) }
    val busy = store.rowActionSessionId != null
    NuphosAlertDialog(onDismissRequest = { if (!busy) { onClose(); store.clearRowActionError() } },
        title = { Text(stringResource(if (target.isBot) R.string.agent_rename_bot else R.string.agent_rename_task)) },
        text = { Column {
            NuphosFormField(value = title, onValueChange = { title = it }, singleLine = true,
                enabled = !busy, label = { Text(stringResource(R.string.agent_title)) }, isError = ai.nuphos.android.data.ConversationActions.validTitle(title) == null,
                modifier = Modifier.testTag("rename-field"))
            store.rowActionError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        } },
        confirmButton = { NuphosDialogButton(enabled = !busy && ai.nuphos.android.data.ConversationActions.validTitle(title) != null,
            onClick = { scope.launch { if (store.rename(target, title)) onClose() } }) { Text(stringResource(if (busy) R.string.agent_saving else R.string.agent_save)) } },
        dismissButton = { NuphosDialogButton(enabled = !busy, onClick = { onClose(); store.clearRowActionError() }) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
internal fun UnlinkConfirmation(target: AgentConversation, busy: Boolean, error: String?, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    NuphosAlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(R.string.agent_unlink_task_title)) },
        text = { Column {
            Text(stringResource(R.string.agent_unlink_task_body, target.displayTitle))
            if (error != null) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 12.dp))
        } },
        confirmButton = { NuphosDialogButton(onClick = onConfirm, enabled = !busy) { Text(stringResource(if (busy) R.string.agent_unlinking else R.string.agent_unlink)) } },
        dismissButton = { NuphosDialogButton(onClick = onDismiss, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
    )
}

private fun meta(conversation: AgentConversation, status: String?): String {
    val parts = mutableListOf<String>()
    if (!status.isNullOrEmpty()) parts += status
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
            NuphosFilledButton(onClick = onAction, modifier = Modifier.padding(top = 16.dp)) { Text(action) }
        }
        footer?.invoke()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewChatComposer(nav: NavHostController) {
    ai.nuphos.android.ui.chat.NewTaskLauncher(nav)
}

/**
 * The "Choose runtime" picker for [selection] in the current workspace, as New Task and New Bot ask for it.
 * With [signInId], it only signs that runtime in.
 */
@Composable
internal fun rememberRuntimeChoice(selection: ai.nuphos.android.session.RuntimeSelections.Selection?, signInId: String? = null): ai.nuphos.android.session.RuntimeSetupStore? {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val auth = ai.nuphos.android.ui.LocalAuthSession.current
    val account = auth.user?.id
    val team = store.selectedTeam
    val revision = store.workspaceRevision
    val consentRevision = ai.nuphos.android.session.AiAccess.revision
    val authGeneration = auth.generation
    val administrator = { store.selectedTeam == team && store.selectedTeam?.isAdministrator == true }
    return remember(account, team, revision, consentRevision, authGeneration, selection, signInId) {
        if (team != null && selection != null && auth.token != null) ai.nuphos.android.session.RuntimeSetupStore(
            ai.nuphos.android.data.AgentRuntimeApi(auth.token!!, team.id), scope,
            { auth.generation == authGeneration && auth.user?.id == account && auth.aiAllowed &&
                ai.nuphos.android.session.AiAccess.revision == consentRevision && store.workspaceRevision == revision && store.selectedTeam == team },
            administrator, selection,
            { if (auth.generation == authGeneration && auth.user?.id == account) auth.signOut(ai.nuphos.android.data.NuphosApi.Failure.Unauthorized.message) },
            loginAllowed = { if (signInId != null) it.id == signInId else administrator() && it.kind == "external" },
            useSelectedRuntime = signInId == null) else null
    }
}

/** Signs the picker's selected [runtime] in again, as the Runtimes page does, over the picker. */
@Composable
internal fun RuntimeSignInSheet(runtime: ai.nuphos.android.data.AgentRuntime, devices: List<ai.nuphos.android.data.RuntimeDevice>, onDismiss: () -> Unit) {
    val auth = ai.nuphos.android.ui.LocalAuthSession.current
    val team = LocalAgentStore.current.selectedTeam ?: return
    val account = auth.user?.id ?: return
    val token = auth.token ?: return
    val destination = ai.nuphos.android.session.inventoryDestination(runtime, team.isAdministrator, devices)
    // Devices read empty while loading and after a failed poll: a sign-in once offered stays.
    var offered by remember(runtime.id) { mutableStateOf(false) }
    if (destination == ai.nuphos.android.session.InventoryDestination.ProviderSignIn) offered = true
    val setup = rememberRuntimeChoice(remember(account, team.id) { auth.runtimeSelections.bind(account, team.id) }, runtime.id) ?: return
    if (offered) RuntimeSetupSheet(setup, onDismiss, initialManaging = true, initialSignInRuntimeId = runtime.id,
        inventoryMode = true, devices = devices, computer = remember(token, team.id) { ai.nuphos.android.data.AgentRuntimeApi(token, team.id) })
    else RuntimeInventoryInstructions(runtime, destination, onClose = onDismiss,
        teammate = runtime.local?.let { local -> devices.none { it.id == local.deviceId } } == true)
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
    voiceRequest: Long = 0,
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
    if (selection?.reselectionRequired == true) NuphosTextButton(onClick = { setupVisible = true }, enabled = setup != null && auth.aiAllowed, modifier = Modifier.padding(horizontal = 4.dp)) {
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
        voiceRequest = voiceRequest,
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
        taskComposer = true,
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
