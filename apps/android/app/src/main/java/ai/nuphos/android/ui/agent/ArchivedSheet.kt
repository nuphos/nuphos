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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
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
import androidx.compose.ui.unit.dp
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
 * The user's archived conversations, over the Tasks list as on iOS. It reads them each time it opens,
 * and opening a row closes it before the chat opens. Restore stays in the chat's own menu.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArchivedSheet(onDismiss: () -> Unit, onOpen: (AgentConversation) -> Unit) {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    LaunchedEffect(store, store.selectedTeam?.id) { store.loadArchived() }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        // Full height whatever the row count, as iOS presents it.
        Column(Modifier.fillMaxSize().testTag("archived-sheet")) {
            Row(Modifier.padding(start = 20.dp, end = 8.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.agent_archived), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                IconButton(onClick = { scope.launch { sheetState.hide() }.invokeOnCompletion { onDismiss() } }) {
                    Icon(Icons.Outlined.Close, stringResource(R.string.agent_close))
                }
            }
            LazyColumn(Modifier.fillMaxWidth().testTag("archived-list")) {
                // Every entry, Load more and Retry included, sits between hairlines as in the iOS list.
                items(store.archived, key = { it.sessionId }) { row ->
                    ArchivedDivider()
                    ArchivedConversationRow(row) {
                        // The chat reads its title from the row: the Tasks list does not hold archived rows.
                        store.session(row)
                        scope.launch { sheetState.hide() }.invokeOnCompletion { onOpen(row) }
                    }
                }
                if (store.archivedFailed) {
                    item(key = "archived:retry") {
                        ArchivedDivider()
                        ArchivedActionRow(stringResource(R.string.shell_retry)) { scope.launch { store.loadArchived(more = store.archivedFailedMore) } }
                    }
                } else if (store.archivedHasMore) {
                    item(key = "archived:more") {
                        ArchivedDivider()
                        ArchivedActionRow(stringResource(R.string.agent_load_more), enabled = !store.archivedLoading) {
                            scope.launch { store.loadArchived(more = true) }
                        }
                    }
                }
                if (store.archived.isNotEmpty() || store.archivedFailed) item(key = "archived:end") { ArchivedDivider() }
            }
        }
    }
}

@Composable
private fun ArchivedConversationRow(row: AgentConversation, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button, onClick = onClick)
            .testTag("archived-row:${row.sessionId}").padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(row.displayTitle, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(HistoryTime.format(row.lastActiveAt), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
}

@Composable
private fun ArchivedDivider() = HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)

/** Load more and Retry: a plain row in the list, as iOS shows them, not a centered button. */
@Composable
private fun ArchivedActionRow(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Text(label, style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.38f),
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .wrapContentHeight(Alignment.CenterVertically).padding(horizontal = 16.dp, vertical = 12.dp))
}
