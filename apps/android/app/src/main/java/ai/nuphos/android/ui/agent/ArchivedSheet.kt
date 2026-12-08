package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.ui.LocalAgentStore
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import kotlinx.coroutines.launch

/** The entry to the Archived list: the last row of Tasks, and the same under an empty list (iOS #4993). */
@Composable
internal fun ArchivedRow(onClick: () -> Unit, modifier: Modifier = Modifier, centered: Boolean = false) {
    Row(
        modifier.heightIn(min = 44.dp).clickable(role = Role.Button, onClick = onClick).testTag("tasks-archived")
            .padding(top = 8.dp, bottom = 8.dp, end = if (centered) 16.dp else 0.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The mark sits where a project's folder does, so the label lines up with the project names.
        Box(Modifier.padding(start = if (centered) 0.dp else TreeGeometry.GUTTER.dp).size(width = TreeGeometry.MARK.dp, height = TreeGeometry.FOLDER.dp),
            contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.task_archived), contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(TreeGeometry.FOLDER.dp))
        }
        Text(stringResource(R.string.agent_archived), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = if (centered) 0.dp else 12.dp))
    }
}

/**
 * The user's archived conversations, over the Tasks list as on iOS (`ArchivedList.swift`). It reads them each
 * time it opens, and opening a row closes it before the chat opens. Restore stays in the chat's own menu.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArchivedSheet(onDismiss: () -> Unit, onOpen: (AgentConversation) -> Unit) {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    LaunchedEffect(store, store.selectedTeam?.id) { store.loadArchived() }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        // iOS's large sheet stops 8dp under the status bar, and a plain `.sheet` shows no grabber.
        modifier = Modifier.statusBarsPadding().padding(top = 8.dp),
        dragHandle = null,
    ) {
        // Full height whatever the row count, as iOS presents it.
        Column(Modifier.fillMaxSize().testTag("archived-sheet")) {
            // `.navigationBarTitleDisplayMode(.inline)`: the title centred at 17 semibold in a 56dp sheet bar,
            // with Done as the confirmation action at its end.
            Box(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.agent_archived), style = IosText.headline, color = MaterialTheme.colorScheme.primary,
                    maxLines = 1, modifier = Modifier.testTag("archived-title"))
                TextButton(onClick = { scope.launch { sheetState.hide() }.invokeOnCompletion { onDismiss() } },
                    modifier = Modifier.align(Alignment.CenterEnd).testTag("archived-done")) {
                    Text(stringResource(R.string.done), style = IosText.headline, color = MaterialTheme.colorScheme.primary)
                }
            }
            LazyColumn(Modifier.fillMaxWidth().testTag("archived-list")) {
                // A plain iOS list: no rule above the first row, one under every row, Load more and Retry included.
                items(store.archived, key = { it.sessionId }) { row ->
                    ArchivedConversationRow(row) {
                        // The chat reads its title from the row: the Tasks list does not hold archived rows.
                        store.session(row)
                        scope.launch { sheetState.hide() }.invokeOnCompletion { onOpen(row) }
                    }
                    ArchivedDivider()
                }
                if (store.archivedFailed) {
                    item(key = "archived:retry") {
                        ArchivedActionRow(stringResource(R.string.shell_retry)) { scope.launch { store.loadArchived(more = store.archivedFailedMore) } }
                        ArchivedDivider()
                    }
                } else if (store.archivedHasMore) {
                    item(key = "archived:more") {
                        ArchivedActionRow(stringResource(R.string.agent_load_more), enabled = !store.archivedLoading) {
                            scope.launch { store.loadArchived(more = true) }
                        }
                        ArchivedDivider()
                    }
                }
            }
        }
    }
}

/** iOS's row: the title in `Theme.Text.body` (callout 16) medium, the time in `Theme.Text.label` (footnote 13) muted, 3 apart. */
@Composable
private fun ArchivedConversationRow(row: AgentConversation, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).testTag("archived-row:${row.sessionId}")
            .padding(horizontal = ArchivedListMetrics.INSET.dp, vertical = ArchivedListMetrics.ROW_VERTICAL.dp)
            .heightIn(min = ArchivedListMetrics.ROW_MIN_HEIGHT.dp),
        verticalArrangement = Arrangement.spacedBy(ArchivedListMetrics.LINE_SPACING.dp, Alignment.CenterVertically),
    ) {
        Text(row.displayTitle, style = IosText.callout, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.primary,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(HistoryTime.format(row.lastActiveAt), style = IosText.footnote, color = LocalMuted.current, maxLines = 1)
    }
}

/** A plain list's separator: a hairline from the text's inset to the trailing edge. */
@Composable
private fun ArchivedDivider() = HorizontalDivider(Modifier.padding(start = ArchivedListMetrics.INSET.dp).testTag("archived-divider"),
    thickness = Dp.Hairline, color = IosColor.separator)

/** Load more and Retry: a plain row in the list, as iOS shows them, in the list's tint at body size. */
@Composable
private fun ArchivedActionRow(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Text(label, style = IosText.body,
        color = MaterialTheme.colorScheme.primary.copy(alpha = if (enabled) 1f else 0.38f),
        modifier = Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = ArchivedListMetrics.INSET.dp, vertical = ArchivedListMetrics.ROW_VERTICAL.dp)
            .heightIn(min = ArchivedListMetrics.ROW_MIN_HEIGHT.dp).wrapContentHeight(Alignment.CenterVertically))
}

/** iOS `ArchivedList.swift`'s measures, in points, which the device test reads back. */
internal object ArchivedListMetrics {
    /** A plain `List` row's leading and trailing inset, where its separator starts. */
    const val INSET = 16
    /** The row's `.frame(minHeight: 44)`. */
    const val ROW_MIN_HEIGHT = 44
    /** The `VStack(spacing: 3)` between the title and the time. */
    const val LINE_SPACING = 3
    /** A list cell's own top and bottom margin around that frame. */
    const val ROW_VERTICAL = 4
}
