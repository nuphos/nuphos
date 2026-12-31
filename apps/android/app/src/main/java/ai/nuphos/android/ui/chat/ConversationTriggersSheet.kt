package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosSwitch
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import ai.nuphos.android.data.ConversationTrigger
import ai.nuphos.android.data.ConversationTriggersApi
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConversationTriggersSheet(
    token: String, team: String, session: String,
    /** Starts a message asking the agent to change a Trigger; without one, the details say to ask in the conversation. */
    onEdit: ((String) -> Unit)? = null,
    /** The Trigger whose details open as soon as it is read, as a post's card does (#6602). */
    opening: String? = null,
    onDismiss: () -> Unit,
) {
    var opened by remember(token, team, session) { mutableStateOf(opening) }
    var triggers by remember(token, team, session) { mutableStateOf<List<ConversationTrigger>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var failure by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf<Set<String>>(emptySet()) }
    var revision by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val loadFailed = stringResource(R.string.chat_triggers_load_failed)
    val updateFailed = stringResource(R.string.chat_triggers_update_failed)
    suspend fun reload() {
        try {
            val requested = revision
            val rows = ConversationTriggersApi.list(token, team, session)
            if (requested != revision) return
            triggers = rows
            failure = null
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { failure = e.message ?: loadFailed }
        finally { loading = false }
    }
    LaunchedEffect(token, team, session) { while (true) { reload(); delay(30_000) } }
    // iOS presents it at the large detent.
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.fillMaxHeight(), dragHandle = null) {
        val openedTrigger = triggers.firstOrNull { it.id == opened }
        BackHandler(enabled = openedTrigger != null) { opened = null }
        if (openedTrigger != null) TriggerDetails(openedTrigger, onBack = { opened = null }, onEdit = onEdit?.let { edit -> { draft: String -> edit(draft); onDismiss() } })
        else ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(stringResource(R.string.chat_triggers_title), actions = { NuphosSheetTextAction(stringResource(R.string.done), ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), Modifier.testTag("triggers-close"), emphasized = true) }) }) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(horizontal = 24.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            
            if (loading) NuphosSpinner()
            failure?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (!loading && triggers.isEmpty() && failure == null) Text(stringResource(R.string.chat_triggers_empty))
            triggers.forEach { trigger ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    // The row opens what the Trigger sends; the switch beside it stays a separate control.
                    Column(Modifier.weight(1f).clickable(role = Role.Button) { opened = trigger.id }.testTag("trigger-row-${trigger.id}"),
                        verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(trigger.name, style = MaterialTheme.typography.titleSmall)
                        Text(trigger.schedule, style = MaterialTheme.typography.bodySmall)
                        nextRunLabel(trigger)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        trigger.pauseReason?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = NuphosTheme.colors.warning) }
                    }
                    val enableLabel = stringResource(R.string.chat_trigger_enable, trigger.name)
                    NuphosSwitch(checked = trigger.enabled, enabled = trigger.canManage && trigger.id !in pending,
                        modifier = Modifier.semantics { contentDescription = enableLabel },
                        onCheckedChange = { enabled ->
                            if (trigger.id !in pending) {
                                pending = pending + trigger.id
                                scope.launch {
                                    try {
                                        ConversationTriggersApi.toggle(token, team, trigger.id, enabled)
                                        revision++
                                        reload()
                                    } catch (e: CancellationException) { throw e }
                                    catch (e: Exception) { failure = e.message ?: updateFailed }
                                    finally { pending = pending - trigger.id }
                                }
                            }
                        })
                }
            }
            NuphosTextButton(onClick = { scope.launch { reload() } }) { Text(stringResource(R.string.chat_triggers_refresh)) }
        }
}
    }
}

/** When the Trigger runs next; none for an email or calendar Trigger, whose schedule line already names the event it waits for. */
@Composable
private fun nextRunLabel(trigger: ConversationTrigger): String? {
    val next = trigger.nextRunAt?.let { runCatching {
        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(Instant.parse(it))
    }.getOrNull() }
    return when {
        !trigger.enabled -> stringResource(R.string.chat_trigger_paused)
        next != null -> stringResource(R.string.chat_trigger_next_run, next)
        trigger.triggerType == "webhook" -> stringResource(R.string.chat_trigger_waiting_webhook)
        trigger.triggerType == "composio" -> null
        else -> stringResource(R.string.chat_trigger_no_upcoming_runs)
    }
}

/** What a Trigger sends and when; Edit hands a message for the agent to the composer, since the agent changes Triggers. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TriggerDetails(trigger: ConversationTrigger, onBack: () -> Unit, onEdit: ((String) -> Unit)?) {
    Column(Modifier.fillMaxWidth()) {
        ai.nuphos.android.ui.components.NuphosTopBar(
            background = Color.Transparent,
            windowInsets = WindowInsets(0, 0, 0, 0),
            navigation = { ai.nuphos.android.ui.components.NuphosBackButton(onClick = onBack, contentDescription = stringResource(R.string.chat_back)) },
        ) {
            Text(trigger.name, style = ai.nuphos.android.ui.theme.IosText.headline, textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.testTag("trigger-title").semantics { heading() })
        }
        // Instruction, schedule and action as separate groups, like the iOS sections and Desktop cards.
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // A webhook Trigger sends what arrives, so it has no instruction to show.
            trigger.messageTemplate?.takeIf { it.isNotBlank() }?.let { instruction ->
                TriggerGroup {
                    SelectionContainer {
                        Text(instruction, Modifier.testTag("trigger-instruction"), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            TriggerGroup {
                Text(trigger.schedule, style = MaterialTheme.typography.bodyMedium)
                nextRunLabel(trigger)?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                trigger.pauseReason?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = NuphosTheme.colors.warning) }
            }
            // A viewer reads the schedule and instruction; changing a Trigger is for those who manage it, as on iOS.
            if (trigger.canManage) {
                if (onEdit != null) {
                    val draft = stringResource(R.string.chat_trigger_edit_draft, trigger.name)
                    NuphosTonalButton(onClick = { onEdit(draft) }, Modifier.fillMaxWidth().testTag("trigger-edit")) { Text(stringResource(R.string.chat_trigger_edit)) }
                } else {
                    TriggerGroup {
                        Text(stringResource(R.string.chat_trigger_ask_to_change), style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

@Composable
private fun TriggerGroup(content: @Composable ColumnScope.() -> Unit) {
    // Body text by default, so only the next-run line reads as secondary.
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp), content = content)
    }
}
