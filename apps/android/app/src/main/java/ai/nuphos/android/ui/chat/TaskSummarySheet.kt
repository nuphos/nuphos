package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.data.ConversationTrigger
import ai.nuphos.android.data.ConversationTriggersApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.model.TransferUpload
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.components.RuntimeMark
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.ui.text.style.TextOverflow
import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.size
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.CancellationException
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.chats.BotQuestionCard
import ai.nuphos.android.ui.chats.rememberQuestionConnect
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.font.FontWeight
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosRadius
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TaskSummarySheet(
    session: ChatSession,
    token: String,
    children: List<AgentConversation>,
    allowed: () -> Boolean,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit,
    /** A Bot's card: with one, this is the Bot's details, its dispatched Tasks listed right after its questions. */
    lead: (@Composable () -> Unit)? = null,
    /** Whether a trigger row opens the triggers to edit. */
    canManage: Boolean = true,
) {
    val inbox = remember(session, token) { OpenQuestions(OpenQuestions.Api(token, session.teamId)) }
    val scope = rememberCoroutineScope()
    val connect = rememberQuestionConnect(inbox, allowed)
    var selectedId by remember(session) { mutableStateOf<String?>(null) }
    var attempted by remember(inbox) { mutableStateOf(false) }
    var triggers by remember(inbox) { mutableStateOf<List<ConversationTrigger>?>(null) }
    var triggersFailed by remember(inbox) { mutableStateOf(false) }
    var showTriggers by remember(inbox) { mutableStateOf(false) }
    val uriHandler = LocalUriHandler.current
    val childIds = remember(children) { children.mapTo(mutableSetOf()) { it.sessionId } }
    suspend fun refreshTriggers() {
        if (!allowed()) return
        try {
            triggers = ConversationTriggersApi.list(token, session.teamId, session.sessionId)
            triggersFailed = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            triggersFailed = true
        }
    }
    val questions = inbox.list.filter { it.sessionId == session.sessionId || it.sessionId in childIds }
    val selected = questions.firstOrNull { it.id == selectedId }
    val snapshot = session.runtimeObservation?.snapshot
    val background = remember(snapshot) { taskSummaryBackground(snapshot) }
    fun closePane() {
        if (selectedId != null) selectedId = null else onDismiss()
    }

    LaunchedEffect(inbox, allowed()) {
        pollTaskSummary(
            allowed,
            { inbox.refresh(); attempted = true },
            { session.refreshResources() },
            { session.refreshDownloads() },
            { refreshTriggers() },
        )
    }
    LaunchedEffect(selectedId, selected) {
        if (selectedId != null && selected == null) selectedId = null
    }
    if (showTriggers && allowed()) {
        ConversationTriggersSheet(token, session.teamId, session.sessionId) {
            showTriggers = false
            scope.launch { refreshTriggers() }
        }
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        // Bot details sits on the page's canvas with its cards on the surface, as on iOS.
        containerColor = if (lead != null) MaterialTheme.colorScheme.background else BottomSheetDefaults.ContainerColor,
    ) {
        BackHandler(enabled = selected != null) { selectedId = null }
        Column(
            // The keyboard takes its height off the sheet, so an editor's buttons scroll above it (#4084).
            Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState())
                // Bot details: iOS's 16dp around and between its cards (AgentSummaryPanel.swift).
                .padding(horizontal = if (lead != null) 16.dp else 20.dp, vertical = 12.dp).testTag("task-summary"),
            verticalArrangement = Arrangement.spacedBy(if (lead != null) 16.dp else 12.dp),
        ) {
            // As iOS's inline title: the name centred at 17sp, with Done where the sheet is confirmed.
            if (lead != null && selected == null) Box(Modifier.fillMaxWidth().heightIn(min = 44.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.chat_bot_details_title), style = IosText.headline,
                    color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.testTag("bot-details-title"))
                TextButton(onClick = onDismiss, Modifier.align(Alignment.CenterEnd).testTag("bot-details-done")) {
                    Text(stringResource(R.string.done), style = IosText.headline)
                }
            } else Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(when {
                        selected != null -> R.string.chat_summary_question
                        lead != null -> R.string.chat_bot_details_title
                        else -> R.string.chat_summary_title
                    }),
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleLarge,
                )
                IconButton(onClick = ::closePane) {
                    Icon(Icons.Outlined.Close, stringResource(
                        if (selected == null) R.string.chat_summary_close else R.string.chat_summary_close_question,
                    ))
                }
            }
            if (selected != null) {
                key(selected.id) {
                    BotQuestionCard(
                        selected,
                        showsFrom = selected.sessionId != session.sessionId,
                        onOpen = { onOpen(selected.sessionId) },
                        onAnswer = { if (allowed()) inbox.answer(selected, it, scope) },
                        onForm = { if (allowed()) inbox.answer(selected, it, scope) },
                        failure = inbox.failures[selected.id],
                        onConnect = { connect(selected) },
                    )
                }
            } else {
                lead?.invoke()
                val boxed = lead != null
                // Bot details shows its questions only when there are some.
                if (lead == null || questions.isNotEmpty()) SummarySection(boxed) {
                Text(stringResource(R.string.chat_summary_needs_input), style = sectionTitle(boxed))
                when {
                    !inbox.loaded && !attempted -> CircularProgressIndicator()
                    !inbox.loaded -> TextButton(onClick = { scope.launch { inbox.refresh() } }) {
                        Text(stringResource(R.string.shell_retry))
                    }
                    questions.isEmpty() -> Text(stringResource(R.string.chat_summary_no_questions))
                    // In a Bot's details, iOS's summary row: a 14dp mark, the question, then the Task.
                    boxed -> questions.forEach { question ->
                        Row(
                            Modifier.fillMaxWidth().clickable { selectedId = question.id }.padding(vertical = 3.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Outlined.HelpOutline, null, Modifier.padding(top = 3.dp).size(14.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(question.request.question, style = IosText.subheadline.copy(fontWeight = FontWeight.Medium),
                                    color = MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Text(question.title, style = IosText.caption, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                                inbox.failures[question.id]?.let { failure ->
                                    Text(failure, style = IosText.caption, color = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                    else -> questions.forEach { question ->
                        Column(
                            Modifier.fillMaxWidth().clickable { selectedId = question.id }.padding(vertical = 8.dp),
                        ) {
                            Text(question.request.question, style = MaterialTheme.typography.bodyLarge)
                            Text(question.title, style = MaterialTheme.typography.bodySmall)
                            inbox.failures[question.id]?.let { failure ->
                                Text(failure, color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
                }
                if (background.isNotEmpty()) SummarySection(boxed) {
                    Text(stringResource(R.string.chat_summary_background), style = sectionTitle(boxed))
                    background.forEach { work ->
                        key(work.id) {
                            var expanded by remember { mutableStateOf(false) }
                            Column(Modifier.fillMaxWidth()) {
                                Column(Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(vertical = 8.dp)) {
                                    Text(work.title ?: stringResource(R.string.chat_summary_command))
                                    Text(stringResource(R.string.chat_summary_running), style = MaterialTheme.typography.bodySmall)
                                }
                                if (expanded) {
                                    if (work.output.isEmpty()) {
                                        Text(stringResource(R.string.chat_summary_running))
                                    } else {
                                        if (work.outputTruncated) {
                                            Text(
                                                stringResource(R.string.chat_summary_output_truncated),
                                                style = MaterialTheme.typography.bodySmall,
                                            )
                                        }
                                        SelectionContainer {
                                            Text(work.output, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                // After background work, as iOS orders them.
                if (lead != null && children.isNotEmpty()) SummarySection(boxed) {
                    Text(stringResource(R.string.chat_summary_children), style = sectionTitle(boxed))
                    children.forEach { task -> BotTaskRow(task) { if (allowed()) onOpen(task.sessionId) } }
                }
                // Bot details leaves out Changes, as on Desktop (#4080): they belong to the Bot's tasks.
                val changes = session.linkedResources.resources.filter { it.supported }
                if (lead == null && changes.isNotEmpty()) SummarySection(boxed) {
                    Text(stringResource(R.string.chat_summary_changes), style = sectionTitle(boxed))
                    changes.forEach { change ->
                        val url = change.safeUrl
                        SummaryContextRow(change.title, "${change.chip} · ${change.state}",
                            R.drawable.ic_task_summary_git_pull_request, url != null) {
                            if (allowed() && url != null) {
                                runCatching { uriHandler.openUri(url) }
                            }
                        }
                    }
                }
                if (lead == null && children.isNotEmpty()) {
                    Text(stringResource(R.string.chat_summary_children), style = sectionTitle(boxed))
                    children.forEach { child ->
                        val status = when {
                            questions.any { it.sessionId == child.sessionId } -> R.string.chat_summary_needs_input
                            child.activeRun != null && child.activeRun != JsonValue.Null -> R.string.chat_summary_running
                            else -> R.string.chat_summary_idle
                        }
                        SummaryContextRow(child.displayTitle, stringResource(status),
                            R.drawable.ic_task_summary_layers, enabled = true) {
                            if (allowed()) onOpen(child.sessionId)
                        }
                    }
                }
                if (session.canReadDownloads && session.downloads.isNotEmpty()) SummarySection(boxed) {
                    Text(stringResource(R.string.chat_summary_files), style = sectionTitle(boxed))
                    session.downloads.forEach { group ->
                        key(group.groupId) {
                            val canDownload = { allowed() && session.canReadDownloads }
                            TransferCard(
                                TransferUpload(group.groupId, group.files.map { it.fileName }),
                                { session.transferGroup(group.groupId) },
                                canDownload(),
                                canDownload,
                                compact = true,
                            )
                        }
                    }
                }
                SummarySection(boxed) {
                Text(stringResource(R.string.chat_summary_triggers), style = sectionTitle(boxed))
                val listedTriggers = triggers
                when {
                    triggersFailed && listedTriggers.isNullOrEmpty() -> TextButton(
                        onClick = { scope.launch { refreshTriggers() } },
                    ) { Text(stringResource(R.string.shell_retry)) }
                    listedTriggers == null -> CircularProgressIndicator()
                    listedTriggers.isEmpty() -> if (boxed) Text(stringResource(R.string.chat_bot_details_no_triggers),
                        style = IosText.footnote, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        else Text(stringResource(R.string.chat_summary_no_triggers))
                    else -> listedTriggers.forEach { trigger ->
                        SummaryContextRow(trigger.name,
                            if (trigger.enabled) trigger.schedule else stringResource(R.string.chat_summary_paused),
                            R.drawable.ic_task_summary_clock, enabled = canManage) {
                            if (allowed()) showTriggers = true
                        }
                    }
                }
                }
            }
        }
    }
}

@Composable
private fun SummaryContextRow(title: String, subtitle: String, @DrawableRes icon: Int, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onClick).padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(20.dp))
        Column {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(subtitle, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/**
 * The card a Bot's details are laid out in, its card and each section alike, as iOS's SummaryCard:
 * the surface, a 14dp corner with a hairline ring, 16dp inside and 12dp between its rows.
 */
@Composable
internal fun SummaryCard(
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    spacing: androidx.compose.ui.unit.Dp = 12.dp,
    content: @Composable ColumnScope.() -> Unit,
) = Column(
    Modifier.fillMaxWidth().testTag("summary-card").background(MaterialTheme.colorScheme.surface, NuphosRadius.card)
        .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), NuphosRadius.card).padding(16.dp),
    horizontalAlignment = horizontalAlignment, verticalArrangement = Arrangement.spacedBy(spacing), content = content,
)

/** A section's title: iOS's 15sp semibold in a Bot details card, the Task summary's own otherwise. */
@Composable
private fun sectionTitle(boxed: Boolean) =
    if (boxed) IosText.subheadline.copy(fontWeight = FontWeight.SemiBold) else MaterialTheme.typography.titleMedium

/** A section: in its own card in Bot details, laid out as before in the Task summary. */
@Composable
private fun SummarySection(boxed: Boolean, content: @Composable ColumnScope.() -> Unit) =
    if (boxed) SummaryCard(content = content)
    else Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)

/** A Task a Bot dispatched, as its details list it: what it is doing at a glance. */
@Composable
private fun BotTaskRow(task: AgentConversation, onClick: () -> Unit) {
    val state = LocalAgentStore.current.taskState(task)
    val waiting = state == AgentStore.TaskState.Waiting
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 6.dp).testTag("bot-task-row"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RuntimeMark(task.agentRuntime, 22.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(task.displayTitle, style = IosText.subheadline.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                when (state) {
                    AgentStore.TaskState.Waiting -> stringResource(R.string.chat_summary_needs_input)
                    AgentStore.TaskState.Running -> stringResource(R.string.chat_summary_running)
                    AgentStore.TaskState.Idle -> stringResource(R.string.chat_summary_idle_since, HistoryTime.format(task.lastActiveAt))
                },
                style = IosText.caption, maxLines = 1,
                color = if (waiting) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        // One slot for the dot and the spinner, so the states line up.
        Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
            when (state) {
                AgentStore.TaskState.Waiting -> Box(Modifier.size(7.dp).background(MaterialTheme.colorScheme.tertiary, CircleShape))
                // On its track, so a frame early in the sweep still reads as a spinner.
                AgentStore.TaskState.Running -> CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, trackColor = MaterialTheme.colorScheme.outlineVariant)
                AgentStore.TaskState.Idle -> {}
            }
        }
        Icon(Icons.Outlined.ChevronRight, contentDescription = null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

internal data class TaskSummaryWork(
    val id: String,
    val title: String?,
    val output: String = "",
    val outputTruncated: Boolean = false,
)

private const val MAX_SUMMARY_OUTPUT = 6_000

internal fun taskSummaryBackground(snapshot: JsonValue?): List<TaskSummaryWork> {
    val terminals = snapshot?.get("tools")?.arrayValue.orEmpty().mapNotNull { tool ->
        val terminal = tool["terminal"] ?: return@mapNotNull null
        if (terminal["status"]?.stringValue != "running") return@mapNotNull null
        val id = tool["id"]?.stringValue ?: return@mapNotNull null
        val output = terminal["output"]?.stringValue.orEmpty()
        var start = (output.length - MAX_SUMMARY_OUTPUT).coerceAtLeast(0)
        if (start > 0 && output[start].isLowSurrogate()) start++
        TaskSummaryWork(id, terminal["command"]?.stringValue, output.substring(start), outputTruncated = start > 0)
    }
    val listed = terminals.mapTo(mutableSetOf()) { it.id }
    val finished = setOf("completed", "failed", "cancelled", "stopped")
    val tasks = snapshot?.get("asyncTasks")?.objectValue.orEmpty().toSortedMap().mapNotNull { (key, task) ->
        if (task["state"]?.stringValue in finished || task["toolCallId"]?.stringValue in listed) return@mapNotNull null
        TaskSummaryWork(task["id"]?.stringValue ?: key, task["name"]?.stringValue ?: key)
    }
    return (terminals + tasks).distinctBy { it.id }
}

internal suspend fun pollTaskSummary(allowed: () -> Boolean, vararg reads: suspend () -> Unit) {
    while (allowed()) {
        for (read in reads) {
            if (!allowed()) return
            read()
        }
        delay(20_000)
    }
}
