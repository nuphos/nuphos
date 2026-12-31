package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * One row of the queued strip, as iOS `QueuedStrip.Item`: a message this device still holds
 * for the turn (`local.<index>`) or one waiting in the server queue (its message id).
 */
internal data class QueuedStripItem(
    val id: String,
    val text: String,
    /** Being sent into the running turn right now. */
    val steering: Boolean = false,
    /** Already on its way, so it can no longer be taken back. */
    val locked: Boolean = false,
) {
    val local get() = id.startsWith(LOCAL)
    /** Where a local message sits in the session's own queue. */
    val localIndex get() = if (local) id.removePrefix(LOCAL).toIntOrNull() else null

    companion object { const val LOCAL = "local." }
}

/**
 * The strip's rows in run order, as iOS builds them (ConversationView.swift:419-420): local first, then the server's.
 * The server keeps a message queued until its run says something, when the chat already shows it: as on Desktop
 * (`waitingMessages`), a message [inChat] has no row, unless a usage limit has [held] the queue.
 */
internal fun queuedStripItems(
    local: List<String>,
    server: List<AgentChatApi.QueuedMessage>,
    steering: Set<String> = emptySet(),
    held: Boolean = false,
    inChat: (String) -> Boolean = { false },
    lockedLocal: (Int) -> Boolean = { false },
): List<QueuedStripItem> =
    local.mapIndexed { index, text -> QueuedStripItem("${QueuedStripItem.LOCAL}$index", text, locked = lockedLocal(index)) } +
        server.filter { held || !inChat(it.id) }.map { QueuedStripItem(it.id, it.text, steering = it.id in steering) }

/** iOS `QueuedStrip` (ConversationView.swift:1208-1287), in the same numbers. */
internal object QueuedStripMetrics {
    val horizontal = 16.dp
    val bottom = 6.dp
    val spacing = 6.dp
    val headerInset = 4.dp
    val listMaxHeight = 136.dp
    val rowRadius = 12.dp
    val rowStart = 12.dp
    val rowEnd = 4.dp
    val rowVertical = 4.dp
    val rowSpacing = 8.dp
    val button = 28.dp
    val glyph = 16.dp
    const val disabledAlpha = 0.35f
}

/**
 * What waits behind the running turn: one strip for the messages this device holds and the
 * server's queue, as on iOS. Tapping a row brings its text back into the composer, the arrow
 * sends a server-queued message into the running turn, and × takes the message back.
 *
 * [notices] is for what Android says that iOS does not: a failed queue read and a take-back
 * whose text still needs restoring.
 */
@Composable
internal fun QueuedStrip(
    items: List<QueuedStripItem>,
    hold: UsageHoldNotice?,
    canSteer: Boolean,
    onEdit: (QueuedStripItem) -> Unit,
    onSteer: (QueuedStripItem) -> Unit,
    onRemove: (QueuedStripItem) -> Unit,
    modifier: Modifier = Modifier,
    /** Rows answer taps: the task is writable and no queue call is in flight. */
    enabled: Boolean = true,
    /** The composer can take a row's text right now. */
    canEdit: Boolean = enabled,
    notices: (@Composable ColumnScope.() -> Unit)? = null,
) {
    if (items.isEmpty() && hold == null && notices == null) return
    Column(
        modifier.fillMaxWidth().padding(horizontal = QueuedStripMetrics.horizontal).padding(bottom = QueuedStripMetrics.bottom)
            .testTag("queued-strip"),
        verticalArrangement = Arrangement.spacedBy(QueuedStripMetrics.spacing),
    ) {
        if (items.isNotEmpty() || hold != null) {
            Text(
                if (hold != null) stringResource(hold.text, *hold.args.toTypedArray()) else stringResource(R.string.composer_queued_messages),
                style = IosText.caption2,
                color = LocalMuted.current,
                modifier = Modifier.padding(horizontal = QueuedStripMetrics.headerInset)
                    .testTag(if (hold != null) "server-queue-held" else "queued-strip-header"),
            )
        }
        notices?.invoke(this)
        if (items.isNotEmpty()) {
            // Where the screen is short the list gives way, not what follows the strip, as a SwiftUI
            // ScrollView does under `frame(maxHeight: 136)`: the caller weights the strip for that.
            Column(
                Modifier.weight(1f, fill = false).heightIn(max = QueuedStripMetrics.listMaxHeight)
                    .verticalScroll(rememberScrollState()).testTag("queued-strip-list"),
                verticalArrangement = Arrangement.spacedBy(QueuedStripMetrics.spacing),
            ) {
                items.forEachIndexed { index, item ->
                    QueuedRow(item, index + 1, canSteer = canSteer, enabled = enabled, canEdit = canEdit,
                        onEdit = onEdit, onSteer = onSteer, onRemove = onRemove)
                }
            }
        }
    }
}

@Composable
private fun QueuedRow(
    item: QueuedStripItem,
    number: Int,
    canSteer: Boolean,
    enabled: Boolean,
    canEdit: Boolean,
    onEdit: (QueuedStripItem) -> Unit,
    onSteer: (QueuedStripItem) -> Unit,
    onRemove: (QueuedStripItem) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    // `Theme.body` on `Theme.sunken`.
    CompositionLocalProvider(LocalContentColor provides colors.secondary) {
        Row(
            Modifier.fillMaxWidth().testTag("queued:${item.id}")
                .clip(RoundedCornerShape(QueuedStripMetrics.rowRadius)).background(colors.primaryContainer)
                .padding(start = QueuedStripMetrics.rowStart, end = QueuedStripMetrics.rowEnd)
                .padding(vertical = QueuedStripMetrics.rowVertical),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(QueuedStripMetrics.rowSpacing),
        ) {
            val label = stringResource(R.string.composer_queued_message_row, number, item.text)
            // The row is the edit button, as on iOS: there is no separate Edit.
            Row(
                Modifier.weight(1f).heightIn(min = QueuedStripMetrics.button)
                    .clickable(enabled = canEdit && !item.locked, onClickLabel = stringResource(R.string.composer_edit_in_composer),
                        role = Role.Button) { onEdit(item) }
                    .semantics { contentDescription = label }
                    .testTag("queued-edit:${item.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(QueuedStripMetrics.rowSpacing),
            ) {
                Icon(painterResource(R.drawable.composer_lucide_text_cursor_input), contentDescription = null,
                    modifier = Modifier.size(QueuedStripMetrics.glyph))
                Text("$number", style = IosText.caption2.copy(fontFeatureSettings = "tnum"), color = LocalMuted.current)
                Text(item.text, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.footnote, modifier = Modifier.weight(1f))
            }
            if (!item.local) {
                Box(
                    Modifier.size(QueuedStripMetrics.button).alpha(if (canSteer) 1f else QueuedStripMetrics.disabledAlpha).clip(CircleShape)
                        .clickable(enabled = enabled && canSteer && !item.steering, role = Role.Button) { onSteer(item) }
                        .testTag("queued-steer:${item.id}"),
                    contentAlignment = Alignment.Center,
                ) {
                    val steer = stringResource(R.string.composer_send_into_turn)
                    if (item.steering) NuphosSpinner(Modifier.size(12.dp).semantics { contentDescription = steer },
                        color = LocalContentColor.current)
                    else Icon(painterResource(R.drawable.composer_lucide_corner_down_right), contentDescription = steer,
                        modifier = Modifier.size(QueuedStripMetrics.glyph))
                }
            }
            Box(
                Modifier.size(QueuedStripMetrics.button).clip(CircleShape)
                    .clickable(enabled = enabled && !item.locked, role = Role.Button) { onRemove(item) }
                    .testTag("queued-remove:${item.id}"),
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.dock_lucide_x), contentDescription = stringResource(R.string.composer_take_back),
                    modifier = Modifier.size(QueuedStripMetrics.glyph))
            }
        }
    }
}

/**
 * What only Android says in the strip: the queue could not be read, or a message was taken back
 * and its text is not in the composer yet. iOS has no counterpart, so these keep their own rows.
 */
@Composable
internal fun ColumnScope.QueueNotices(queue: ai.nuphos.android.session.ServerQueueStore, onRefresh: () -> Unit, onRestore: () -> Unit) {
    queue.error?.let { problem ->
        Column(Modifier.padding(horizontal = QueuedStripMetrics.headerInset).testTag("queued-strip-error")) {
            Text(problem, color = MaterialTheme.colorScheme.error, style = IosText.footnote)
            NuphosTextButton(onClick = onRefresh, enabled = queue.busy.isEmpty()) { Text(stringResource(R.string.composer_refresh_queue)) }
        }
    }
    queue.recoveredText?.let { text ->
        Column(Modifier.padding(horizontal = QueuedStripMetrics.headerInset).testTag("queued-strip-recovered")) {
            Text(stringResource(R.string.composer_taken_back), style = IosText.footnote)
            androidx.compose.foundation.text.selection.SelectionContainer { Text(text.text, style = IosText.footnote) }
            if (text.files.isNotEmpty()) {
                val queuedAttachment = stringResource(R.string.composer_queued_attachment)
                Text(text.files.joinToString(", ") { it.filename ?: queuedAttachment }, style = IosText.footnote)
            }
            NuphosTextButton(onClick = onRestore) { Text(stringResource(R.string.composer_restore_draft)) }
        }
    }
}

/** The strip's status line while the agent's usage limit holds the queue, as on Desktop. */
internal data class UsageHoldNotice(val text: Int, val args: List<Int> = emptyList())

internal fun usageHoldNotice(held: ai.nuphos.android.data.AgentChatApi.UsageHold?, now: java.time.Instant = java.time.Instant.now()): UsageHoldNotice? {
    held ?: return null
    val reset = ai.nuphos.android.ui.agent.ResetsIn.of(held.until, now)
        ?: return UsageHoldNotice(R.string.composer_queue_usage_held)
    return when {
        reset.days > 0 -> UsageHoldNotice(R.string.composer_queue_usage_held_days, listOf(reset.days.toInt(), reset.hours.toInt()))
        reset.hours > 0 -> UsageHoldNotice(R.string.composer_queue_usage_held_hours, listOf(reset.hours.toInt(), reset.minutes.toInt()))
        else -> UsageHoldNotice(R.string.composer_queue_usage_held_minutes, listOf(reset.minutes.toInt()))
    }
}
