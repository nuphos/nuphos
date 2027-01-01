package ai.nuphos.android.ui.boards

import ai.nuphos.android.R
import ai.nuphos.android.model.TeamBoardOrder
import ai.nuphos.android.model.TeamBoardSummary
import ai.nuphos.android.model.canEditBoard
import ai.nuphos.android.session.TeamBoardsStore
import ai.nuphos.android.ui.agent.ConversationRowInteractions
import ai.nuphos.android.ui.agent.dismissRowActionsOnOutsidePress
import ai.nuphos.android.ui.chats.BotRowSwipe
import ai.nuphos.android.ui.chats.BotSwipeAction
import ai.nuphos.android.ui.components.GroupedCard
import ai.nuphos.android.ui.components.GroupedHeader
import ai.nuphos.android.ui.components.GroupedList
import ai.nuphos.android.ui.components.GroupedRow
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import ai.nuphos.android.ui.components.NuphosMenu
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.components.NuphosPullToRefresh
import ai.nuphos.android.ui.components.NuphosSecondaryButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.PageEmptyState
import ai.nuphos.android.ui.components.PageLoadFailure
import ai.nuphos.android.ui.components.pressable
import ai.nuphos.android.ui.theme.Fold
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * The team's Boards (iOS `TeamBoardsPage`): pinned ones first, then folders and Boards in no folder, in the order
 * the team shares. [detailEmpty] is whether the pane beside a [wide] list shows nothing yet.
 */
@Composable
internal fun TeamBoardsPage(
    boards: TeamBoardsStore?,
    canEdit: Boolean,
    wide: Boolean,
    selectedId: String?,
    detailEmpty: Boolean,
    onOpen: (boardId: String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    when {
        boards == null || (!boards.loaded && !boards.failed) ->
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { NuphosSpinner(Modifier.testTag("boards.loading")) }
        boards.failed -> PageLoadFailure(stringResource(R.string.boards_load_failed), tag = "boards.error") {
            NuphosSecondaryButton(stringResource(R.string.try_again), { scope.launch { boards.refresh() } }, Modifier.testTag("boards.retry"))
        }
        // The empty page is a list too, so it can still be pulled. One pull covers both: the Boards arrive before the
        // folders, and the reload must outlive the empty page it started on.
        else -> NuphosPullToRefresh(boards::refresh, Modifier.fillMaxSize()) {
            if (boards.boards.isEmpty() && boards.folders.isEmpty()) LazyColumn(Modifier.fillMaxSize(), contentPadding = LocalNuphosChromeInsets.current) {
                item {
                    PageEmptyState(R.drawable.home_tab_boards, stringResource(R.string.boards_title), stringResource(R.string.boards_empty),
                        Modifier.fillParentMaxSize(), tag = "boards.empty")
                }
            } else BoardList(boards, canEdit, wide, selectedId, onOpen)
        }
    }
    // A wide screen fills its empty pane once each time the tab opens, so Back can still empty it.
    var offered by remember(boards) { mutableStateOf(false) }
    val first = boards?.let { store -> (store.pinned.firstOrNull() ?: firstBoard(store.entries))?.id }
    LaunchedEffect(wide, first, offered) {
        if (!wide || first == null || offered) return@LaunchedEffect
        offered = true
        if (detailEmpty) onOpen(first)
    }
}

@Composable
private fun BoardList(boards: TeamBoardsStore, canEdit: Boolean, wide: Boolean, selectedId: String?, onOpen: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val interactions = remember { ConversationRowInteractions() }
    val pinned = boards.pinned
    val entries = boards.entries
    val gap = if (wide) 16.dp else 18.dp
    val rowHeight = if (wide) 44.dp else 46.dp
    val chrome = LocalNuphosChromeInsets.current

    @Composable
    fun BoardEntry(board: TeamBoardSummary, tag: String, first: Boolean, last: Boolean, pin: Boolean = board.isPinned, nested: Boolean = false) =
        BoardRow(board, "$tag.${board.id}", first, last, pin, nested, rowHeight, wide, wide && board.id == selectedId, interactions,
            onOpen = { onOpen(board.id) }, onTogglePin = if (canEditBoard(board.access, canEdit)) ({ scope.launch { boards.togglePin(board) } }) else null)

    LazyColumn(
        Modifier.fillMaxSize().dismissRowActionsOnOutsidePress(interactions).testTag("boards.list"),
        contentPadding = PaddingValues(top = chrome.calculateTopPadding() + 16.dp, bottom = chrome.calculateBottomPadding() + gap),
    ) {
        if (boards.foldersFailed) item(key = "folders-failed") {
            GroupedCard(first = true, last = true) {
                GroupedRow(rowHeight) {
                    Text(stringResource(R.string.boards_folders_failed), Modifier.weight(1f).padding(vertical = 8.dp),
                        style = IosText.footnote, color = NuphosTheme.colors.textTertiary)
                    Box(Modifier.height(48.dp).pressable { scope.launch { boards.refresh() } }.testTag("boards.folders.retry"),
                        contentAlignment = Alignment.Center) {
                        Text(stringResource(R.string.try_again), style = IosText.footnote, fontWeight = FontWeight.SemiBold,
                            color = NuphosTheme.colors.textPrimary)
                    }
                }
            }
            Spacer(Modifier.height(gap))
        }
        if (pinned.isNotEmpty()) {
            item(key = "pinned") {
                GroupedHeader(stringResource(R.string.boards_pinned), Modifier.testTag("boards.pinned.header"), R.drawable.bot_pin)
            }
            itemsIndexed(pinned, key = { _, board -> "pinned:${board.id}" }) { index, board ->
                BoardEntry(board, "boards.pinned.row", first = index == 0, last = index == pinned.lastIndex, pin = true)
            }
            item(key = "all") {
                Spacer(Modifier.height(gap))
                GroupedHeader(stringResource(R.string.boards_all))
            }
        }
        itemsIndexed(entries, key = { _, entry ->
            when (entry) {
                is TeamBoardOrder.Entry.Folder -> "folder:${entry.folder.id}"
                is TeamBoardOrder.Entry.Board -> "board:${entry.board.id}"
            }
        }) { index, entry ->
            when (entry) {
                is TeamBoardOrder.Entry.Folder -> Column {
                    val open = boards.isExpanded(entry.folder.id) && entry.boards.isNotEmpty()
                    FolderRow(entry, boards.isExpanded(entry.folder.id), last = !open, rowHeight) { boards.toggleFolder(entry.folder.id) }
                    Fold(open, instant = entry.boards.size > NuphosMotion.LONG_FOLD_ROWS) {
                        Column {
                            entry.boards.forEachIndexed { row, board ->
                                BoardEntry(board, "boards.row", first = false, last = row == entry.boards.lastIndex, nested = true)
                            }
                        }
                    }
                }
                // Neighbouring Boards share one card; a folder is a card of its own.
                is TeamBoardOrder.Entry.Board -> BoardEntry(entry.board, "boards.row",
                    first = entries.getOrNull(index - 1) !is TeamBoardOrder.Entry.Board,
                    last = entries.getOrNull(index + 1) !is TeamBoardOrder.Entry.Board)
            }
        }
    }
}

@Composable
private fun FolderRow(entry: TeamBoardOrder.Entry.Folder, expanded: Boolean, last: Boolean, rowHeight: Dp, onToggle: () -> Unit) {
    val state = stringResource(if (expanded) R.string.chat_expanded else R.string.chat_collapsed)
    val muted = NuphosTheme.colors.textTertiary
    GroupedCard(first = true, last = last) {
        GroupedRow(rowHeight, Modifier.pressable(onClick = onToggle).semantics { stateDescription = state }
            .testTag("boards.folder.${entry.folder.id}")) {
            Icon(painterResource(if (expanded) R.drawable.home_toolbar_chevron_down else R.drawable.chats_lucide_chevron_right), null,
                Modifier.size(13.dp), tint = muted)
            Icon(painterResource(R.drawable.dock_lucide_folder), null, Modifier.size(16.dp), tint = muted)
            Text(entry.folder.name, Modifier.weight(1f), style = IosText.subheadline, fontWeight = FontWeight.Medium,
                color = NuphosTheme.colors.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(java.text.NumberFormat.getIntegerInstance().format(entry.boards.size),
                style = IosText.footnote.copy(fontFeatureSettings = "tnum"), color = muted)
        }
    }
}

/** One Board. [onTogglePin] is there only for someone who may change pins: by a swipe, a long press or TalkBack's actions. */
@Composable
private fun BoardRow(
    board: TeamBoardSummary,
    tag: String,
    first: Boolean,
    last: Boolean,
    pin: Boolean,
    nested: Boolean,
    rowHeight: Dp,
    wide: Boolean,
    selected: Boolean,
    interactions: ConversationRowInteractions,
    onOpen: () -> Unit,
    onTogglePin: (() -> Unit)?,
) {
    val muted = NuphosTheme.colors.textTertiary
    val pinLabel = stringResource(if (board.isPinned) R.string.pins_unpin else R.string.pins_pin)
    val pinIcon = if (board.isPinned) R.drawable.bot_pin_off else R.drawable.bot_pin
    GroupedCard(first, last) {
        BotRowSwipe(tag, leading = null,
            trailing = onTogglePin?.let { BotSwipeAction("pin", pinLabel, painterResource(pinIcon), color = NuphosTheme.colors.textLink, invoke = it) },
            interactions, accessibilityActions = emptyList()) {
            GroupedRow(
                rowHeight,
                Modifier.pressable(onLongClickLabel = onTogglePin?.let { pinLabel }, onLongClick = onTogglePin?.let { { interactions.menu(tag) } }) {
                    if (interactions.revealedId != null) interactions.dismiss() else onOpen()
                }.semantics {
                    if (wide) this.selected = selected
                    if (onTogglePin != null) customActions = listOf(CustomAccessibilityAction(pinLabel) { onTogglePin(); true })
                }.testTag(tag),
                inset = if (nested) GroupedList.nestedInset else GroupedList.inset,
                selected = selected,
            ) {
                Icon(painterResource(R.drawable.home_tab_boards), null, Modifier.size(15.dp), tint = muted)
                Text(board.title, Modifier.weight(1f), style = IosText.subheadline, color = NuphosTheme.colors.textPrimary,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (pin) Icon(painterResource(R.drawable.bot_pin), null, Modifier.size(12.dp).testTag("boards.pin-badge"), tint = muted)
                if (!wide) Icon(painterResource(R.drawable.chats_lucide_chevron_right), null, Modifier.size(12.dp), tint = muted)
            }
        }
        if (onTogglePin != null) NuphosMenu(expanded = interactions.menuId == tag, onDismissRequest = interactions::dismiss) {
            NuphosMenuItem(
                text = pinLabel,
                onClick = { interactions.dismiss(); onTogglePin() },
                modifier = Modifier.testTag("menu.pin"),
                leadingIcon = { Icon(painterResource(pinIcon), null, Modifier.size(16.dp), tint = it) },
            )
        }
    }
}

/** The first Board in the list's own order, inside a folder or not. */
internal fun firstBoard(entries: List<TeamBoardOrder.Entry>): TeamBoardSummary? = entries.firstNotNullOfOrNull {
    when (it) {
        is TeamBoardOrder.Entry.Board -> it.board
        is TeamBoardOrder.Entry.Folder -> it.boards.firstOrNull()
    }
}
