package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.session.ArchivedList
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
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

/** The user's archived conversations. Restore stays in the chat's own menu, as on iOS. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArchivedScreen(nav: NavHostController) {
    val store = LocalAgentStore.current
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    // Each time the list opens, and again when a chat opened from it is left.
    LaunchedEffect(store, store.selectedTeam?.id) { store.loadArchived() }
    Scaffold(
        // The same ground as the Tasks list this opens from.
        containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.agent_archived)) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.chat_back))
                    }
                },
            )
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    try { store.loadArchived() } finally { refreshing = false }
                }
            },
            modifier = Modifier.fillMaxSize().padding(padding).testTag("archived-refresh"),
        ) {
            LazyColumn(Modifier.fillMaxSize().testTag("archived-list")) {
                items(store.archived, key = { it.sessionId }) { row ->
                    ArchivedConversationRow(row) {
                        // The chat reads its title from the row: the Tasks list does not hold archived rows.
                        store.session(row)
                        nav.navigate("conversation/${android.net.Uri.encode(row.sessionId)}") { launchSingleTop = true }
                    }
                }
                if (store.archivedFailed) {
                    item(key = "archived:retry") {
                        TextButton(onClick = { scope.launch { store.loadArchived(more = ArchivedList.retriesNextPage(store.archived)) } },
                            modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.shell_retry)) }
                    }
                } else if (store.archivedHasMore) {
                    item(key = "archived:more") {
                        TextButton(onClick = { scope.launch { store.loadArchived(more = true) } }, enabled = !store.archivedLoading,
                            modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.agent_load_more)) }
                    }
                }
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
