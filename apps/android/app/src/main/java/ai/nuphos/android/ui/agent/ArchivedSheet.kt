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
import androidx.compose.foundation.lazy.itemsIndexed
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.LocalMuted
import kotlinx.coroutines.launch

/** The entry to the Archived list: the last row of Tasks, and the same under an empty list (iOS #4993). */
@Composable
internal fun ArchivedRow(onClick: () -> Unit, modifier: Modifier = Modifier, centered: Boolean = false) {
    Row(
        modifier
            .heightIn(min = 44.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .testTag("tasks-archived")
            .padding(
                start = if (centered) 16.dp else TreeGeometry.GUTTER.dp,
                end = TreeGeometry.TRAILING_INSET.dp,
                top = 8.dp,
                bottom = 8.dp,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = if (centered) Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally) else Arrangement.Start,
    ) {
        if (centered) {
            Icon(
                painterResource(R.drawable.task_archived),
                contentDescription = null,
                tint = LocalMuted.current,
                modifier = Modifier.size(TreeGeometry.FOLDER.dp),
            )
            Text(
                stringResource(R.string.agent_archived),
                style = IosText.footnote,
                fontWeight = FontWeight.Medium,
                color = LocalMuted.current,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        } else {
            // The mark sits where a project's folder does, so the label lines up with the project names.
            Box(
                Modifier.size(width = TreeGeometry.MARK.dp, height = TreeGeometry.FOLDER.dp),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painterResource(R.drawable.task_archived),
                    contentDescription = null,
                    tint = LocalMuted.current,
                    modifier = Modifier.size(TreeGeometry.FOLDER.dp),
                )
            }
            Text(
                stringResource(R.string.agent_archived),
                style = IosText.footnote,
                fontWeight = FontWeight.Medium,
                color = LocalMuted.current,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = TreeGeometry.AVATAR_TEXT_SPACING.dp),
            )
        }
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
        // iOS's large sheet starts right under the status bar, and a plain `.sheet` shows no grabber.
        modifier = Modifier.statusBarsPadding(),
        dragHandle = null,
    ) {
        // Full height whatever the row count, as iOS presents it.
        Column(Modifier.fillMaxSize().testTag("archived-sheet")) {
            // `.navigationBarTitleDisplayMode(.inline)` in a sheet: a 70dp bar with the title, 17 semibold, centred
            // 38 under the sheet's top, and Done as the confirmation action 20 from its end.
            Box(Modifier.fillMaxWidth().height(ArchivedListMetrics.BAR.dp).padding(top = ArchivedListMetrics.BAR_TOP.dp)
                .padding(horizontal = ArchivedListMetrics.BAR_HORIZONTAL.dp), contentAlignment = Alignment.Center) {
                // Kept clear of Done on both sides, so a large font ends the title before it reaches the button.
                Text(stringResource(R.string.agent_archived), style = IosText.headline, color = MaterialTheme.colorScheme.primary,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = ArchivedListMetrics.TITLE_CLEARANCE.dp).testTag("archived-title"))
                TextButton(onClick = { scope.launch { sheetState.hide() }.invokeOnCompletion { onDismiss() } },
                    modifier = Modifier.align(Alignment.CenterEnd).testTag("archived-done")) {
                    Text(stringResource(R.string.done), style = IosText.headline, color = MaterialTheme.colorScheme.primary)
                }
            }
            LazyColumn(Modifier.fillMaxWidth().testTag("archived-list")) {
                // A plain iOS list: a rule above the first row and one under every row, Load more and Retry included.
                itemsIndexed(store.archived, key = { _, row -> row.sessionId }) { index, row ->
                    if (index == 0) ArchivedDivider()
                    ArchivedConversationRow(row) {
                        // The chat reads its title from the row: the Tasks list does not hold archived rows.
                        store.session(row)
                        scope.launch { sheetState.hide() }.invokeOnCompletion { onOpen(row) }
                    }
                    ArchivedDivider()
                }
                if (store.archivedFailed) {
                    item(key = "archived:retry") {
                        if (store.archived.isEmpty()) ArchivedDivider()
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

/**
 * A plain list's separator as iOS 26 draws it: 1 thick, inset 16 at both ends, in black at 9% (white at 12% in
 * dark), lighter than a `Divider`'s hairline.
 */
@Composable
private fun ArchivedDivider() = HorizontalDivider(
    Modifier.padding(horizontal = ArchivedListMetrics.INSET.dp).testTag("archived-divider"),
    thickness = 1.dp, color = if (LocalDarkTheme.current) Color(0x1FFFFFFF) else Color(0x17000000))

/** Load more and Retry: a plain row in the list, as iOS shows them, in the list's tint at body size. */
@Composable
private fun ArchivedActionRow(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Text(label, style = IosText.body,
        color = MaterialTheme.colorScheme.primary.copy(alpha = if (enabled) 1f else 0.38f),
        modifier = Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = ArchivedListMetrics.INSET.dp)
            .heightIn(min = ArchivedListMetrics.ACTION_ROW_MIN_HEIGHT.dp).wrapContentHeight(Alignment.CenterVertically))
}

/** iOS `ArchivedList.swift`'s measures, in points, which the device test reads back. */
internal object ArchivedListMetrics {
    /** A plain `List` row's leading and trailing inset, where its separator starts. */
    const val INSET = 16
    /** The row's `.frame(minHeight: 44)`. */
    const val ROW_MIN_HEIGHT = 44
    /** The `VStack(spacing: 3)` between the title and the time. */
    const val LINE_SPACING = 3
    /** A plain list cell's own top and bottom margin around that frame: a two-line row is 74 tall. */
    const val ROW_VERTICAL = 15
    /** A plain list row with one line of body text, as Load more and Retry: 51 tall. */
    const val ACTION_ROW_MIN_HEIGHT = 51
    /** The sheet's inline bar: 70 tall, its title and Done centred 38 under the sheet's top, Done 20 from the edge. */
    const val BAR = 70
    const val BAR_TOP = 6
    const val BAR_HORIZONTAL = 20
    /** Room the centred title leaves at each end of the bar for Done. */
    const val TITLE_CLEARANCE = 72
}
