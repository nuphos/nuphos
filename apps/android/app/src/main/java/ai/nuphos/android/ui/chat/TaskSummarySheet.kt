package ai.nuphos.android.ui.chat

import androidx.compose.foundation.shape.RoundedCornerShape
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosPullBox
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.R
import ai.nuphos.android.data.BotGuestChat
import ai.nuphos.android.data.BotGuestChatsApi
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.size
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.CancellationException
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.session.LiveToolOutput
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material3.ButtonDefaults
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.font.FontWeight
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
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
    onLink: (String) -> Unit,
    /** A Bot's card: with one, this is the Bot's details, its dispatched Tasks listed right after its questions. */
    lead: (@Composable () -> Unit)? = null,
    /** Under Needs your input: what the Bot may use, as iOS `AgentSummaryPanel.access`. */
    access: (@Composable () -> Unit)? = null,
    /** Whether a trigger row opens the triggers to edit, and whether Bot details shows Triggers at all. */
    canManage: Boolean = true,
    /** Archives the Task and leaves it. With it, a Task's summary has iOS's Task actions card. */
    onArchive: (suspend () -> Unit)? = null,
    /** Starts a message asking the agent to change a Trigger; the summary closes so the composer is in view. */
    onEditTrigger: ((String) -> Unit)? = null,
    /** The viewer owns this Bot, so its details list the chats it is in without them. */
    listsGuestChats: Boolean = false,
) {
    val showsTriggers = lead == null || canManage
    val inbox = remember(session, token) { OpenQuestions(OpenQuestions.Api(token, session.teamId)) }
    val scope = rememberCoroutineScope()
    val connect = rememberQuestionConnect(inbox, allowed)
    var selectedId by remember(session) { mutableStateOf<String?>(null) }
    var attempted by remember(inbox) { mutableStateOf(false) }
    var triggers by remember(inbox) { mutableStateOf<List<ConversationTrigger>?>(null) }
    var triggersFailed by remember(inbox) { mutableStateOf(false) }
    var showTriggers by remember(inbox) { mutableStateOf(false) }
    var guestChats by remember(inbox) { mutableStateOf(emptyList<BotGuestChat>()) }
    var guestChat by remember(inbox) { mutableStateOf<BotGuestChat?>(null) }
    // Kept here: the details leave the screen while a chat is open.
    var showsAllGuestChats by remember(inbox) { mutableStateOf(false) }
    val detailsScroll = rememberScrollState()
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
    // Needs your input, as the Inbox: a snoozed question waits on nobody till its time (#6542).
    val questions = inbox.waiting.filter { it.sessionId == session.sessionId || it.sessionId in childIds }
    val selected = questions.firstOrNull { it.id == selectedId }
    val snapshot = session.runtimeObservation?.snapshot
    val liveOutput = session.liveToolOutput
    val background = remember(snapshot, liveOutput) { taskSummaryBackground(snapshot, liveOutput) }
    suspend fun refreshGuestChats() {
        if (!allowed()) return
        // A failed read keeps what was listed; the next poll tries again.
        try { guestChats = BotGuestChatsApi.list(token, session.teamId, session.sessionId) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) {}
    }
    val openGuestChat = guestChat.takeIf { listsGuestChats && selected == null }
    fun closePane() {
        when {
            selectedId != null -> selectedId = null
            guestChat != null -> guestChat = null
            else -> onDismiss()
        }
    }

    var refreshing by remember(inbox) { mutableStateOf(false) }
    var archiving by remember(session) { mutableStateOf(false) }
    var archiveError by remember(session) { mutableStateOf<String?>(null) }
    val actionFailed = stringResource(R.string.chat_action_failed_retry)
    // What the sheet reads, as iOS's refresh(): the poll and a pull to refresh run the same pass.
    // Only an owner's Bot details asks for triggers, matching iOS `AgentSummaryPanel.refresh()`.
    val reads = listOfNotNull<suspend () -> Unit>(
        { inbox.refresh(); attempted = true },
        { session.refreshResources() },
        { session.refreshDownloads() },
        if (showsTriggers) ({ refreshTriggers() }) else null,
        if (listsGuestChats) ({ refreshGuestChats() }) else null,
    ).toTypedArray()

    LaunchedEffect(inbox, allowed(), showsTriggers, listsGuestChats) { pollTaskSummary(allowed, *reads) }
    LaunchedEffect(selectedId, selected) {
        if (selectedId != null && selected == null) selectedId = null
    }
    if (showTriggers && allowed()) {
        ConversationTriggersSheet(token, session.teamId, session.sessionId, onEdit = onEditTrigger) {
            showTriggers = false
            scope.launch { refreshTriggers() }
        }
    }
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        // The large detent stops 8dp under the status bar, with the Task dimmed above it.
        // The sheet sits on the page's canvas with its cards on the surface, as on iOS.
        containerColor = MaterialTheme.colorScheme.background,
        // No grabber: the X at the top-left closes it, as the other sheets.
        dragHandle = null,
    ) {
        BackHandler(enabled = selected != null || openGuestChat != null) { closePane() }
        // A chat is its own pane, outside the details' scroll and pull to refresh.
        if (openGuestChat != null) Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
            NuphosSheetHeader(
                title = openGuestChat.label,
                titleModifier = Modifier.testTag("task-summary-title"),
                modifier = Modifier.padding(bottom = 8.dp),
                leading = { NuphosCloseButton(onClick = ::closePane, contentDescription = stringResource(R.string.chat_summary_close)) },
            )
            BotGuestTranscript(openGuestChat, session.sessionId, session.teamId, token, onLink, Modifier.weight(1f))
        } else
        // iOS `.refreshable`: a pull reads the questions, links, files and triggers again.
        // `.presentationDetents([.large])`: the sheet is as tall with one card as with seven.
        NuphosPullBox(isRefreshing = refreshing, modifier = Modifier.fillMaxHeight(), onRefresh = {
            if (!refreshing) scope.launch {
                refreshing = true
                try { refreshTaskSummary(allowed, *reads) } finally { refreshing = false }
            }
        }) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = {

            // As iOS's inline title: the name centred at 17sp, with a close mark at the leading edge on a Bot's details,
            // and a close mark on a Task's summary and on a question.
            // The bar is as tall as its 48dp button and leaves 24dp over the first card, which puts the title 38dp
            // and the card 86dp under the sheet's edge, where iOS's bar puts them.
            val headerName = stringResource(when {
                selected != null -> R.string.chat_summary_question
                lead != null -> R.string.chat_bot_details_title
                else -> R.string.chat_summary_title
            })
            // No visible title: the cards say what the sheet is, and the name stays as the accessibility heading.
            // The bar is laid out 16dp wider each side so its X sits on the cards' left edge.
            NuphosSheetHeader(
                title = "",
                titleModifier = Modifier.testTag(if (lead != null && selected == null) "bot-details-title" else "task-summary-title")
                    .semantics { contentDescription = headerName },
                leading = {
                    NuphosCloseButton(onClick = if (selectedId != null) ::closePane else ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), contentDescription = stringResource(when {
                        selected != null -> R.string.chat_summary_close_question
                        lead != null -> R.string.shell_close
                        else -> R.string.chat_summary_close
                    }), modifier = if (lead != null && selected == null) Modifier.testTag("bot-details-close") else Modifier)
                },
            )
}) {
Column(
            // The keyboard takes its height off the sheet, so an editor's buttons scroll above it (#4084).
            Modifier.fillMaxWidth().imePadding().verticalScroll(detailsScroll).nuphosSheetTopInset()
                // iOS's 16dp around and between the cards (AgentSummaryPanel.swift). The title bar is the top edge.
                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp).testTag("task-summary"),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            ai.nuphos.android.ui.components.NuphosSheetPages(selectedId) { pageId ->
            val page = questions.firstOrNull { it.id == pageId }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            if (page != null) {
                key(page.id) {
                    BotQuestionCard(
                        page,
                        showsFrom = page.sessionId != session.sessionId,
                        onOpen = { onOpen(page.sessionId) },
                        onAnswer = { if (allowed()) inbox.answer(page, it, scope) },
                        onForm = { if (allowed()) inbox.answer(page, it, scope) },
                        failure = inbox.failures[page.id],
                        onConnect = { connect(page) },
                        onLink = onLink,
                    )
                }
            } else {
                lead?.invoke()
                // Always shown for both Tasks and Bots, with "No questions waiting for you." when empty, matching iOS.
                SummaryCard {
                    SectionTitle(R.string.chat_summary_needs_input)
                    when {
                        !inbox.loaded && !attempted -> NuphosSpinner()
                        !inbox.loaded -> NuphosTextButton(onClick = { scope.launch { inbox.refresh() } }) {
                            Text(stringResource(R.string.shell_retry))
                        }
                        questions.isEmpty() -> SummaryNote(stringResource(R.string.chat_summary_no_questions))
                        else -> questions.forEach { question ->
                            SummaryRow(question.request.question, question.title, rememberVectorPainter(Icons.AutoMirrored.Outlined.HelpOutline),
                                Modifier.clickable { selectedId = question.id }, failure = inbox.failures[question.id])
                        }
                    }
                }
                access?.invoke()
                // iOS gives a Task its actions here; a Bot and a Bot's details have none.
                if (lead == null && !session.isBot && onArchive != null) SummaryCard {
                    SectionTitle(R.string.chat_task_actions)
                    // iOS's bordered button: a tinted fill, not a ring, with a 16dp mark and the panel's footnote.
                    NuphosTonalButton(
                        onClick = {
                            archiving = true
                            archiveError = null
                            scope.launch {
                                try { onArchive() } catch (e: CancellationException) { throw e }
                                catch (e: Exception) { archiveError = e.message ?: actionFailed }
                                finally { archiving = false }
                            }
                        },
                        enabled = taskSummaryCanArchive(session.isArchived, session.canArchive) && !archiving,
                        modifier = Modifier.heightIn(min = 34.dp).testTag("task-summary-archive"),
                        shape = NuphosRadius.button, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                        colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
                            contentColor = MaterialTheme.colorScheme.onSurface),
                    ) {
                        Icon(painterResource(R.drawable.task_archived), null, Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(R.string.chat_menu_archive), style = IosText.footnote)
                    }
                    archiveError?.let { Text(it, Modifier.testTag("task-summary-archive-error"), style = IosText.caption, color = MaterialTheme.colorScheme.error) }
                }
                if (background.isNotEmpty()) SummaryCard {
                    SectionTitle(R.string.chat_summary_background)
                    background.forEach { work ->
                        key(work.id) {
                            var expanded by remember { mutableStateOf(false) }
                            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                // iOS's DisclosureGroup: the row, with a chevron that turns as it opens.
                                SummaryRow(work.title ?: stringResource(R.string.chat_summary_command), stringResource(R.string.chat_summary_running),
                                    painterResource(R.drawable.dock_lucide_terminal), Modifier.clickable { expanded = !expanded }) {
                                    Icon(painterResource(R.drawable.chat_lucide_chevron_right), null,
                                        Modifier.size(14.dp).rotate(if (expanded) 90f else 0f), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                if (expanded) {
                                    if (work.output.isEmpty()) {
                                        SummaryNote(stringResource(R.string.chat_summary_running))
                                    } else {
                                        if (work.outputTruncated) SummaryNote(stringResource(R.string.chat_summary_output_truncated))
                                        SelectionContainer {
                                            Text(work.output, fontFamily = FontFamily.Monospace, style = IosText.caption)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                // Bot details leaves out Changes, as on Desktop (#4080): they belong to the Bot's tasks.
                val changes = if (lead == null) session.linkedResources.resources.filter { it.supported } else emptyList()
                if (changes.isNotEmpty()) SummaryCard {
                    SectionTitle(R.string.chat_summary_changes)
                    changes.forEach { change ->
                        val url = change.safeUrl
                        SummaryRow(change.title, "${change.chip} · ${change.state}", painterResource(R.drawable.ic_task_summary_git_pull_request),
                            Modifier.clickable(enabled = url != null) {
                                if (allowed() && url != null) runCatching { uriHandler.openUri(url) }
                            })
                    }
                }
                if (children.isNotEmpty()) SummaryCard {
                    SectionTitle(R.string.chat_summary_children)
                    children.forEach { child ->
                        if (lead != null) BotTaskRow(child) { if (allowed()) onOpen(child.sessionId) }
                        else {
                            val asked = questions.firstOrNull { it.sessionId == child.sessionId }
                            val status = when {
                                asked != null -> questionLine(asked.request.question) ?: stringResource(R.string.chat_summary_needs_input)
                                child.activeRun != null && child.activeRun != JsonValue.Null -> stringResource(R.string.chat_summary_running)
                                else -> stringResource(R.string.chat_summary_idle)
                            }
                            // A waiting sub-task names its question, so its dot says that it waits, as in Bot details.
                            val waiting = asked?.let { @Composable { Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) { WaitingDot() } } }
                            SummaryRow(child.displayTitle, status, painterResource(R.drawable.ic_task_summary_layers),
                                Modifier.clickable { if (allowed()) onOpen(child.sessionId) }.testTag("summary-task"), trailing = waiting)
                        }
                    }
                }
                if (listsGuestChats && guestChats.isNotEmpty()) BotGuestChatsCard(guestChats, showsAllGuestChats, { showsAllGuestChats = it }) { guestChat = it }
                val files = if (session.canReadDownloads) session.downloads else emptyList()
                if (files.isNotEmpty()) SummaryCard {
                    SectionTitle(R.string.chat_summary_files)
                    files.forEach { group ->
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
                val listedTriggers = triggers
                if (showsTriggers) SummaryCard {
                    SectionTitle(R.string.chat_summary_triggers)
                    when {
                        triggersFailed && listedTriggers.isNullOrEmpty() -> NuphosTextButton(
                            onClick = { scope.launch { refreshTriggers() } },
                        ) { Text(stringResource(R.string.shell_retry)) }
                        listedTriggers == null -> NuphosSpinner()
                        listedTriggers.isEmpty() -> SummaryNote(stringResource(
                            if (lead != null) R.string.chat_bot_details_no_triggers else R.string.chat_summary_no_triggers))
                        else -> listedTriggers.forEach { trigger ->
                            SummaryRow(trigger.name,
                                if (trigger.enabled) trigger.schedule else stringResource(R.string.chat_summary_paused),
                                painterResource(R.drawable.ic_task_summary_clock),
                                Modifier.clickable { if (allowed()) showTriggers = true }.testTag("summary-trigger-${trigger.id}"))
                        }
                    }
                }
                if (taskSummaryIsEmpty(lead != null, inbox.loaded, listedTriggers, triggersFailed, questions, background, changes, children, files)) {
                    SummaryEmpty()
                }
            }
            }
            }
        }
}
        }
    }
}

/** iOS `summaryRow`: a 14dp mark beside a 15sp medium title and a 12sp line under it, 12dp apart, 3dp above and below. */
@Composable
private fun SummaryRow(
    title: String, subtitle: String, icon: Painter, modifier: Modifier = Modifier, failure: String? = null,
    trailing: (@Composable () -> Unit)? = null,
) = Row(modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
    Icon(icon, null, Modifier.padding(top = 3.dp).size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = IosText.subheadline.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (subtitle.isNotEmpty()) Text(subtitle, style = IosText.caption, color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (failure != null) Text(failure, style = IosText.caption, color = MaterialTheme.colorScheme.error)
    }
    if (trailing != null) Box(Modifier.align(Alignment.CenterVertically)) { trailing() }
}

/** A card's title: iOS's 15sp semibold. */
@Composable
internal fun SectionTitle(@StringRes title: Int) =
    Text(stringResource(title), style = IosText.subheadline.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurface)

/** A card's plain line, in the panel's 13sp footnote and body colour. */
@Composable
internal fun SummaryNote(text: String) = Text(text, style = IosText.footnote, color = MaterialTheme.colorScheme.onSurfaceVariant)

/**
 * iOS's `ContentUnavailableView` under a Task's cards: a 32dp mark, the title and what will appear here.
 * UIKit sets the title and description sizes, so 22sp bold and 15sp are its defaults, not values from source.
 */
@Composable
private fun SummaryEmpty() = Column(
    Modifier.fillMaxWidth().padding(vertical = 16.dp).testTag("task-summary-empty"),
    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp),
) {
    Icon(painterResource(R.drawable.ic_task_summary_layers), null, Modifier.size(32.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f))
    Text(stringResource(R.string.chat_summary_empty_title), style = IosText.title2Bold, color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center)
    Text(stringResource(R.string.chat_summary_empty_body), style = IosText.subheadline, color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center)
}

/**
 * The card both sheets are laid out in, a Bot's card and each section alike, as iOS's SummaryCard:
 * the surface, a 14dp corner with a hairline ring, 16dp inside and 12dp between its rows.
 */
@Composable
internal fun SummaryCard(
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    spacing: androidx.compose.ui.unit.Dp = 12.dp,
    overlay: (@Composable androidx.compose.foundation.layout.BoxScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val cardModifier = Modifier.fillMaxWidth().testTag("summary-card")
        .background(MaterialTheme.colorScheme.surface, NuphosRadius.card)
        .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), NuphosRadius.card)
    if (overlay == null) {
        Column(
            cardModifier.padding(16.dp),
            horizontalAlignment = horizontalAlignment,
            verticalArrangement = Arrangement.spacedBy(spacing),
            content = content,
        )
    } else {
        Box(cardModifier) {
            Column(
                Modifier.fillMaxWidth().padding(16.dp),
                horizontalAlignment = horizontalAlignment,
                verticalArrangement = Arrangement.spacedBy(spacing),
                content = content,
            )
            overlay()
        }
    }
}

/** A question's first line with words on it, as a Task's row says what it is waiting on; null when it has none. */
internal fun questionLine(question: String): String? =
    question.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }

/** A Task waiting on the viewer: a dot that reads "Needs your input", whatever the row's words say. */
@Composable
private fun WaitingDot() {
    val needsInput = stringResource(R.string.chat_summary_needs_input)
    Box(Modifier.size(7.dp).background(MaterialTheme.colorScheme.onSurface, CircleShape).semantics { contentDescription = needsInput })
}

/** A Task a Bot dispatched, as its details list it: what it is doing at a glance. */
@Composable
internal fun BotTaskRow(task: AgentConversation, onClick: () -> Unit) {
    val state = LocalAgentStore.current.taskState(task)
    val needsInput = stringResource(R.string.chat_summary_needs_input)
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
                    // The oldest open question's first line says what it waits on; the dot says that it waits.
                    AgentStore.TaskState.Waiting -> task.waitingOn?.let { questionLine(it.question) } ?: needsInput
                    AgentStore.TaskState.Running -> stringResource(R.string.chat_summary_running)
                    AgentStore.TaskState.Idle -> stringResource(R.string.chat_summary_idle_since, HistoryTime.format(task.lastActiveAt))
                },
                style = IosText.caption, maxLines = 1, overflow = TextOverflow.Ellipsis,
                color = LocalMuted.current, modifier = Modifier.testTag("bot-task-status"),
            )
        }
        // One slot for the dot and the spinner, so the states line up.
        Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
            when (state) {
                AgentStore.TaskState.Waiting -> WaitingDot()
                AgentStore.TaskState.Running -> NuphosSpinner(Modifier.size(14.dp),
                    color = LocalMuted.current)
                AgentStore.TaskState.Idle -> {}
            }
        }
        Icon(painterResource(R.drawable.chat_lucide_chevron_right), contentDescription = null, Modifier.size(14.dp), tint = LocalMuted.current)
    }
}

internal data class TaskSummaryWork(
    val id: String,
    val title: String?,
    val output: String = "",
    val outputTruncated: Boolean = false,
)

private const val MAX_SUMMARY_OUTPUT = 6_000

internal fun taskSummaryBackground(snapshot: JsonValue?, live: LiveToolOutput = LiveToolOutput()): List<TaskSummaryWork> {
    val terminals = snapshot?.get("tools")?.arrayValue.orEmpty().mapNotNull { tool ->
        val terminal = tool["terminal"] ?: return@mapNotNull null
        if (terminal["status"]?.stringValue != "running") return@mapNotNull null
        val id = tool["id"]?.stringValue ?: return@mapNotNull null
        val output = live.text(id).ifEmpty { terminal["output"]?.stringValue.orEmpty() }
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

/** One pass over the sheet's reads, in order, stopping when access goes. False when it stopped early. */
internal suspend fun refreshTaskSummary(allowed: () -> Boolean, vararg reads: suspend () -> Unit): Boolean {
    for (read in reads) {
        if (!allowed()) return false
        read()
    }
    return true
}

internal suspend fun pollTaskSummary(allowed: () -> Boolean, vararg reads: suspend () -> Unit) {
    while (allowed()) {
        if (!refreshTaskSummary(allowed, *reads)) return
        delay(20_000)
    }
}

/** iOS disables Archive on a Task that is archived already, or that this member may not archive. */
internal fun taskSummaryCanArchive(archived: Boolean, canArchive: Boolean) = !archived && canArchive

/**
 * iOS's "Nothing here yet": a Task's summary whose reads have answered and found nothing to list.
 * [triggers] is null until they are read. A Bot's details never show it.
 */
internal fun taskSummaryIsEmpty(
    botDetails: Boolean, questionsLoaded: Boolean, triggers: List<*>?, triggersFailed: Boolean, vararg content: Collection<*>,
) = !botDetails && questionsLoaded && triggers != null && triggers.isEmpty() && !triggersFailed && content.all { it.isEmpty() }
