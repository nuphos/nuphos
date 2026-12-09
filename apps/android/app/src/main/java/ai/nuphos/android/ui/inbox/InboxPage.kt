package ai.nuphos.android.ui.inbox

import ai.nuphos.android.R
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.BotQuestions
import ai.nuphos.android.session.returnTime
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.chats.BotQuestionCard
import ai.nuphos.android.ui.chats.rememberQuestionConnect
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.PageEmptyState
import ai.nuphos.android.ui.components.SetupEmptyState
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosRadius
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import kotlinx.coroutines.launch
import java.time.Instant

/** Questions grouped by their Bot or Task, with one answer card open at a time. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxPage(inbox: OpenQuestions?, nav: NavHostController, allowed: () -> Boolean) {
    val scope = rememberCoroutineScope()
    val connect = key(inbox?.workspaceId) { rememberQuestionConnect(inbox, allowed) }
    val detailsState = key(inbox?.workspaceId) { rememberSaveableStateHolder() }
    var selectedId by rememberSaveable(inbox?.workspaceId) { mutableStateOf<String?>(null) }
    val listState = key(inbox?.workspaceId) { rememberLazyListState() }
    val questions = inbox?.waiting.orEmpty()
    val groups = BotQuestions.grouped(questions)
    val selected = questions.firstOrNull { it.id == selectedId }

    LaunchedEffect(inbox, selectedId, selected) {
        if (inbox?.loaded == true && selected == null) selectedId = null
    }
    BackHandler(enabled = selected != null) { selectedId = null }

    var refreshing by remember(inbox) { mutableStateOf(false) }

    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).testTag("inbox")) {
        when {
            inbox == null -> InboxLoading(Modifier.align(Alignment.Center))
            !inbox.loaded -> {
                val failure = inbox.loadFailure
                if (failure == null) {
                    InboxLoading(Modifier.align(Alignment.Center))
                } else {
                    Column(
                        Modifier.align(Alignment.Center).padding(32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(failure, color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center)
                        Button(onClick = { scope.launch { inbox.refresh() } }) {
                            Text(stringResource(R.string.shell_retry))
                        }
                    }
                }
            }
            selected != null -> detailsState.SaveableStateProvider(selected.id) {
                fun advance() {
                    val ordered = groups.flatten()
                    val index = ordered.indexOfFirst { it.id == selected.id }
                    selectedId = (ordered.getOrNull(index + 1) ?: ordered.firstOrNull())
                        ?.takeUnless { it.id == selected.id }?.id
                }

                // Above the keyboard, so a short screen scrolls the answer field and Send into view.
                Column(
                    Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 12.dp).testTag("inbox-detail"),
                ) {
                    TextButton(onClick = { selectedId = null }) {
                        Text(stringResource(R.string.chat_back))
                    }
                    BotQuestionCard(
                        selected,
                        onOpen = { nav.navigate("conversation/${selected.sessionId}") },
                        onAnswer = { answer -> if (allowed()) {
                            advance()
                            inbox.answer(selected, answer, scope, inInbox = true)
                        } },
                        onForm = { body -> if (allowed()) {
                            advance()
                            inbox.answer(selected, body, scope, inInbox = true)
                        } },
                        failure = inbox.failures[selected.id],
                        answersInPlace = true,
                        onConnect = { connect(selected) },
                        onDismiss = { reason -> if (allowed()) {
                            advance()
                            inbox.dismiss(selected, reason, scope)
                        } },
                        asksReason = true,
                        onSnooze = { until -> if (allowed()) {
                            advance()
                            inbox.snooze(selected, until, scope)
                        } },
                    )
                }
            }
            // As iOS: pull to refresh over the list and the empty page alike, 16 under the bar.
            else -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = {
                scope.launch { refreshing = true; try { inbox.refresh() } finally { refreshing = false } }
            }, modifier = Modifier.fillMaxSize().padding(top = InboxMetrics.top)) {
                // The empty page is a list too, so it can still be pulled.
                if (groups.isEmpty() && inbox.snoozed.isEmpty()) LazyColumn(Modifier.fillMaxSize()) {
                    item(key = "caught-up") { CaughtUp(Modifier.fillParentMaxSize()) }
                } else LazyColumn(
                    Modifier.fillMaxSize().testTag("inbox-list"),
                    state = listState,
                    contentPadding = PaddingValues(bottom = InboxMetrics.groupGap),
                ) {
                    if (groups.isEmpty()) item(key = "caught-up") { CaughtUp(Modifier.fillMaxWidth().padding(vertical = 32.dp)) }
                    groups.forEachIndexed { index, group ->
                        val source = group.first()
                        item(key = "source:${source.sourceId}") {
                            InboxSource(source, Modifier.padding(top = if (index == 0) 0.dp else InboxMetrics.groupGap))
                        }
                        itemsIndexed(group, key = { _, it -> it.id }) { row, question ->
                            InboxRow(question, first = row == 0, last = row == group.lastIndex,
                                failure = inbox.failures[question.id]) { selectedId = question.id }
                        }
                    }
                    if (inbox.snoozed.isNotEmpty()) item(key = "snoozed") {
                        // The Snoozed section keeps the list's old 16 dp inset; the groups above carry their own.
                        Snoozed(inbox.snoozed.asReversed(), inbox.failures, Modifier.padding(horizontal = InboxMetrics.margin),
                            onUnsnooze = { if (allowed()) inbox.snooze(it, null, scope) })
                    }
                }
            }
        }
    }
}

/** iOS `InboxPage`'s numbers, on iPhone. */
private object InboxMetrics {
    /** Above the list (`.padding(.top, 16)`). */
    val top = 16.dp
    /** Between a group and the screen's edge (`InboxPage.margin`). */
    val margin = 16.dp
    /** A row's content from its card's edge, and the separator's leading inset. */
    val inset = 14.dp
    /** `defaultMinListRowHeight` on iPhone. */
    val rowHeight = 46.dp
    /** `listSectionSpacing` on iPhone. */
    val groupGap = 18.dp
    /** Under a group's header. */
    val headerGap = 6.dp
}

/** iOS `InboxSource`: the Bot's face or the Task's runtime mark at 18, and its name in 13 semibold. */
@Composable
private fun InboxSource(question: BotQuestion, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth()
            .padding(start = InboxMetrics.margin + 4.dp, end = InboxMetrics.margin, bottom = InboxMetrics.headerGap)
            .testTag("inbox-source"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        AgentAvatar(question.sourceId, question.sourceBot?.agentRuntime ?: question.runtime, size = 18.dp, showBadge = false)
        Text(question.sourceTitle, style = IosText.footnote.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * One row of a group's card, as iOS's row over `InboxRowBackground`: the question in one 15sp line, a Bot's
 * question followed by its Task's title in the faint colour, and a chevron; the card's corners on the
 * group's first and last row, and a hairline under every row but the last.
 */
@Composable
private fun InboxRow(question: BotQuestion, first: Boolean, last: Boolean, failure: String?, onClick: () -> Unit) {
    val radius = NuphosRadius.cardCorner
    val shape = RoundedCornerShape(
        topStart = if (first) radius else 0.dp, topEnd = if (first) radius else 0.dp,
        bottomStart = if (last) radius else 0.dp, bottomEnd = if (last) radius else 0.dp,
    )
    val heading = MaterialTheme.colorScheme.primary
    val faint = LocalMuted.current
    val separator = heading.copy(alpha = 0.08f)
    Box(
        Modifier.fillMaxWidth().padding(horizontal = InboxMetrics.margin).clip(shape).background(LocalChatCanvas.current)
            .clickable(role = Role.Button, onClick = onClick).testTag("inbox-question"),
    ) {
        Column(Modifier.fillMaxWidth().heightIn(min = InboxMetrics.rowHeight).padding(horizontal = InboxMetrics.inset),
            verticalArrangement = Arrangement.Center) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val line = buildAnnotatedString {
                    withStyle(SpanStyle(color = heading)) { append(question.request.question) }
                    // A Bot's group names the Task that asked after the question, as on Desktop.
                    if (question.sourceBot != null) withStyle(SpanStyle(color = faint)) { append(" · ${question.title}") }
                }
                Text(line, Modifier.weight(1f).testTag("inbox-question-text"), style = IosText.subheadline,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                // `LucideIcon("chevron-right")` keeps its 16pt frame: the `.font` iOS sets does not size an image.
                Icon(painterResource(R.drawable.chats_lucide_chevron_right), null,
                    Modifier.size(16.dp).testTag("inbox-chevron"), tint = faint)
            }
            if (failure != null) Text(stringResource(R.string.chats_question_send_failed, failure),
                Modifier.padding(bottom = 8.dp), style = IosText.footnote, color = MaterialTheme.colorScheme.error)
        }
        if (!last) HorizontalDivider(Modifier.align(Alignment.BottomStart).padding(start = InboxMetrics.inset)
            .testTag("inbox-separator"), thickness = 0.5.dp, color = separator)
    }
}

/** iOS's `ProgressView().tint(Theme.muted)`. */
@Composable
private fun InboxLoading(modifier: Modifier) {
    CircularProgressIndicator(modifier.testTag("inbox-loading"), color = LocalMuted.current)
}

/** iOS's empty Inbox: `PageEmptyState` with the Lucide inbox, the tab's own icon. */
@Composable
private fun CaughtUp(modifier: Modifier = Modifier) {
    PageEmptyState(R.drawable.home_tab_inbox, stringResource(R.string.shell_inbox_empty_title),
        stringResource(R.string.shell_inbox_empty_body), modifier, tag = "inbox.empty")
}

/** iOS's Inbox without a team: `SetupEmptyState` with Set up a team. */
@Composable
fun InboxNoTeam(onSetup: () -> Unit) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).padding(top = InboxMetrics.top)) {
        SetupEmptyState(stringResource(R.string.shell_inbox_no_team_title), stringResource(R.string.shell_inbox_no_team_body),
            stringResource(R.string.shell_set_up_workspace), onSetup, tag = "inbox.no-team")
    }
}

/** The questions snoozed out of the Inbox, below its list: each with when it comes back, and Unsnooze, and why it failed. */
@Composable
private fun Snoozed(
    questions: List<BotQuestion>,
    failures: Map<String, String>,
    modifier: Modifier = Modifier,
    onUnsnooze: (BotQuestion) -> Unit,
) {
    Column(modifier.fillMaxWidth().padding(top = 8.dp).testTag("inbox-snoozed")) {
        Text(stringResource(R.string.shell_inbox_snoozed), style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        questions.forEach { question ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(question.request.question, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                question.request.snoozedUntil?.let { runCatching { Instant.parse(it) }.getOrNull() }?.let {
                    Text(returnTime(it), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                TextButton(onClick = { onUnsnooze(question) }, Modifier.testTag("inbox-unsnooze")) {
                    Text(stringResource(R.string.shell_inbox_unsnooze))
                }
            }
            failures[question.id]?.let {
                Text(stringResource(R.string.chats_question_send_failed, it), Modifier.testTag("inbox-snoozed-failure"),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
        }
    }
}
