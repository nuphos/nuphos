package ai.nuphos.android.ui.inbox

import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.R
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.ResolvedEntity
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.EntitySheet
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.BotQuestions
import ai.nuphos.android.session.returnTime
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.chat.rememberLinkHandler
import ai.nuphos.android.ui.chat.SecretCardState
import ai.nuphos.android.ui.chats.DecisionSheet
import ai.nuphos.android.ui.chats.DecisionPage
import ai.nuphos.android.ui.chats.summary
import ai.nuphos.android.ui.chats.kindLabel
import ai.nuphos.android.ui.theme.LocalAttention
import ai.nuphos.android.ui.LocalAgentStore
import androidx.compose.ui.unit.sp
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
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import java.time.Instant

internal class InboxSelection(
    private val details: SaveableStateHolder,
    val actionScope: CoroutineScope,
    initialRound: List<String>,
    initialCursor: Int,
) {
    private var round by mutableStateOf(initialRound)
    private var cursor by mutableStateOf(initialCursor)
    private var secretInput: Pair<String, SecretCardState>? = null
    var sourceOrder by mutableStateOf(emptyList<String>())
        private set
    val roundSize get() = round.size

    fun review(cards: List<BotQuestion>, groups: List<List<BotQuestion>>) {
        if (cards.firstOrNull()?.id != round.getOrNull(cursor)) secretInput = null
        sourceOrder = groups.map { it.first().sourceId }
        cursor = 0
        round = cards.map { it.id }
    }

    fun activeIndex(questions: Map<String, BotQuestion>): Int? =
        (cursor until round.size).firstOrNull { round[it] in questions }

    fun idAt(index: Int): String = round[index]

    fun seek(index: Int) {
        if (cursor < index) {
            if (secretInput?.first != round.getOrNull(index)) secretInput = null
            cursor = index
        }
    }

    fun finish() {
        round = emptyList()
        cursor = 0
        secretInput = null
    }

    fun inputFor(question: BotQuestion): SecretCardState? {
        val request = question.secretPart?.secretRequest ?: return null
        val count = request.fields?.size ?: 1
        return secretInput?.takeIf { it.first == question.id && it.second.values.size == count }?.second
            ?: SecretCardState(count, actionScope).also {
                secretInput = question.id to it
            }
    }

    // Keep the same form composition when the window moves it between presentations.
    val answerContent = movableContentOf { id: String, content: @Composable () -> Unit ->
        details.SaveableStateProvider(id, content)
    }

    companion object {
        fun saver(details: SaveableStateHolder, scope: CoroutineScope) = listSaver<InboxSelection, Any>(
            save = { listOf(ArrayList(it.round), it.cursor, ArrayList(it.sourceOrder)) },
            restore = {
                @Suppress("UNCHECKED_CAST")
                InboxSelection(details, scope, it[0] as List<String>, it[1] as Int).apply {
                    sourceOrder = it[2] as List<String>
                }
            },
        )
    }
}

@Composable
internal fun rememberInboxSelection(inbox: OpenQuestions?): InboxSelection = key(inbox?.workspaceId) {
    val details = rememberSaveableStateHolder()
    val scope = rememberCoroutineScope()
    rememberSaveable(saver = InboxSelection.saver(details, scope)) {
        InboxSelection(details, scope, emptyList(), 0)
    }
}

@Composable
internal fun InboxDecision(
    inbox: OpenQuestions?,
    state: InboxSelection,
    nav: NavHostController,
    allowed: () -> Boolean,
    inline: Boolean,
    connect: (BotQuestion) -> Unit,
) {
    if (inbox == null) return
    val byId = inbox.waiting.associateBy { it.id }
    val index = state.activeIndex(byId)
    LaunchedEffect(index, inbox.loaded, state.roundSize) {
        if (index != null) state.seek(index)
        else if (inbox.loaded && state.roundSize > 0) state.finish()
    }
    val openLink = rememberLinkHandler(nav)
    val scope = rememberCoroutineScope()
    if (index == null) {
        if (inline && inbox.loaded && byId.isNotEmpty()) {
            Box(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.inbox_select_question), style = IosText.body, color = LocalMuted.current)
            }
        }
        return
    }
    if (inline) BackHandler(onBack = state::finish)
    val selected = byId.getValue(state.idAt(index))
    val actions = state.actionScope
    val secretInput = state.inputFor(selected)
    fun openConversation(id: String) {
        state.finish()
        nav.navigate("conversation/${android.net.Uri.encode(id)}")
    }
    val content: @Composable () -> Unit = {
        state.answerContent(selected.id) {
            fun advance() { state.seek(index + 1) }
            var linked by remember { mutableStateOf<ResolvedEntity?>(null) }
            fun openQuestionLink(url: String) {
                val ref = EntityRef.from(url)?.takeIf { it.kind == EntityRef.Kind.decision }
                if (ref == null) {
                    state.finish()
                    openLink(url)
                } else scope.launch { linked = inbox.resolve(ref) }
            }
            DecisionPage(selected, onClose = state::finish, onOpen = { openConversation(selected.sessionId) },
                onLink = ::openQuestionLink,
                onAnswer = { if (allowed()) { inbox.answer(selected, it, actions, inInbox = true); advance() } },
                onForm = { if (allowed()) { inbox.answer(selected, it, actions, inInbox = true); advance() } },
                onConnect = { connect(selected) },
                onDismiss = { if (allowed()) { inbox.dismiss(selected, it, actions); advance() } },
                onLater = { if (allowed()) { inbox.snooze(selected, it, actions); advance() } },
                position = if (state.roundSize > 1) stringResource(R.string.decision_card, index + 1, state.roundSize) else null,
                onSkip = if (state.roundSize > 1) ::advance else null,
                failure = inbox.failures[selected.id], askReason = true, inInbox = true, secretInput = secretInput)
            val entity = linked
            val token = if (entity == null) null else LocalAuthSession.current.token
            val team = inbox.workspaceId
            if (entity != null && token != null && team != null) {
                EntitySheet(entity, token, team, onOpenTask = ::openConversation, onLink = ::openQuestionLink,
                    inbox = inbox to scope) { linked = null }
            }
        }
    }
    if (inline) {
        Box(Modifier.fillMaxSize().safeDrawingPadding(), contentAlignment = Alignment.TopCenter) {
            Box(Modifier.widthIn(max = 720.dp).fillMaxSize().testTag("inbox-decision-pane")) { content() }
        }
    } else {
        DecisionSheet(state::finish, content)
    }
}

@Composable
internal fun InboxPage(inbox: OpenQuestions?, nav: NavHostController, allowed: () -> Boolean) {
    val selection = rememberInboxSelection(inbox)
    InboxPage(inbox, selection, allowed, inline = false)
    val connect = key(inbox?.workspaceId) { rememberQuestionConnect(inbox, allowed) }
    InboxDecision(inbox, selection, nav, allowed, inline = false, connect = connect)
}

@Composable
internal fun InboxPage(
    inbox: OpenQuestions?,
    state: InboxSelection,
    allowed: () -> Boolean,
    inline: Boolean,
    onReview: () -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    val listState = key(inbox?.workspaceId) { rememberLazyListState() }
    val questions = inbox?.waiting.orEmpty()
    val chats = LocalAgentStore.current.channels.mapNotNull { c -> c.botId?.let { it to c.title } }.toMap()
    // Removing a group's newest card must not move the remaining cards past other groups.
    val positions = state.sourceOrder.withIndex().associate { it.value to it.index }
    val groups = BotQuestions.grouped(questions).sortedBy { positions[it.first().sourceId] ?: Int.MAX_VALUE }
    val selectedId = if (inline) state.activeIndex(questions.associateBy { it.id })?.let(state::idAt) else null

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
                        NuphosFilledButton(onClick = { scope.launch { inbox.refresh() } }) {
                            Text(stringResource(R.string.shell_retry))
                        }
                    }
                }
            }
            // No pull to refresh, as iOS's Inbox: it reloads quietly whenever Home comes back, 16 under the bar.
            else -> Box(Modifier.fillMaxSize()) {
                val chrome = LocalNuphosChromeInsets.current
                // The empty page is a list too, so it can still be pulled.
                if (groups.isEmpty() && inbox.snoozed.isEmpty()) LazyColumn(Modifier.fillMaxSize(), contentPadding = chrome) {
                    item(key = "caught-up") { CaughtUp(Modifier.fillParentMaxSize()) }
                } else LazyColumn(
                    Modifier.fillMaxSize().testTag("inbox-list"),
                    state = listState,
                    contentPadding = PaddingValues(top = chrome.calculateTopPadding() + InboxMetrics.top, bottom = chrome.calculateBottomPadding() + InboxMetrics.groupGap),
                ) {
                    if (groups.isEmpty()) item(key = "caught-up") { CaughtUp(Modifier.fillMaxWidth().padding(vertical = 32.dp)) }
                    groups.forEachIndexed { index, group ->
                        val source = group.first()
                        item(key = "source:${source.sourceId}") {
                            InboxSource(source, chats[source.sourceId], group.size,
                                Modifier.padding(top = if (index == 0) 0.dp else InboxMetrics.groupGap)) {
                                state.review(group, groups)
                                onReview()
                            }
                        }
                        itemsIndexed(group, key = { _, it -> it.id }) { row, question ->
                            InboxRow(question, first = row == 0, last = row == group.lastIndex,
                                failure = inbox.failures[question.id], selected = question.id == selectedId) {
                                    state.review(listOf(question), groups)
                                    onReview()
                                }
                        }
                    }
                    if (inbox.snoozed.isNotEmpty()) item(key = "snoozed") {
                        Snoozed(inbox.snoozed.asReversed(), inbox.failures,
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
private fun InboxSource(question: BotQuestion, chat: String?, count: Int, modifier: Modifier = Modifier, onReview: () -> Unit) {
    Row(
        modifier.fillMaxWidth()
            .padding(start = InboxMetrics.margin + 4.dp, end = InboxMetrics.margin, bottom = InboxMetrics.headerGap)
            .testTag("inbox-source"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        AgentAvatar(question.sourceId, question.sourceBot?.agentRuntime ?: question.runtime, size = 18.dp, showBadge = false)
        Text(listOfNotNull(question.sourceTitle, chat?.takeIf { it.isNotBlank() && it != question.sourceTitle }).joinToString(" · "), style = IosText.footnote.copy(fontWeight = FontWeight.SemiBold),
            modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (count > 1) {
            Text(pluralStringResource(R.plurals.decision_review_group, count, count), Modifier.heightIn(min = 32.dp).clickable(role = Role.Button, onClick = onReview)
                .testTag("inbox-review-group").wrapContentHeight(Alignment.CenterVertically),
                color = LocalAttention.current, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

/**
 * One row of a group's card, as iOS's row over `InboxRowBackground`: the question in one 15sp line, a Bot's
 * question followed by its Task's title in the faint colour, and a chevron; the card's corners on the
 * group's first and last row, and a hairline under every row but the last.
 */
@Composable
private fun InboxRow(question: BotQuestion, first: Boolean, last: Boolean, failure: String?, selected: Boolean, onClick: () -> Unit) {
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
            .background(if (selected) heading.copy(alpha = 0.08f) else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { if (selected) this.selected = true }
            .testTag("inbox-question"),
    ) {
        Column(Modifier.fillMaxWidth().heightIn(min = InboxMetrics.rowHeight).padding(horizontal = InboxMetrics.inset),
            verticalArrangement = Arrangement.Center) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f).heightIn(min = 64.dp).padding(vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically)) {
                    Text(question.request.question, Modifier.testTag("inbox-question-text"), color = heading,
                        fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    val meta = listOfNotNull(question.title.takeIf { question.sessionId != question.sourceId }, question.kindLabel())
                        .joinToString(" · ").ifBlank { question.summary.orEmpty() }
                    if (meta.isNotBlank()) Text(meta, color = faint, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                val count = question.form?.size ?: 1
                if (count > 1) Text(pluralStringResource(R.plurals.decision_questions, count, count), color = LocalAttention.current, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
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
    NuphosSpinner(modifier.testTag("inbox-loading"), color = LocalMuted.current)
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

/**
 * The questions snoozed out of the Inbox, a section of the same list as iOS's: "Snoozed" in 13 semibold over a
 * card of rows, each the question in 15 (muted, one line), when it comes back in 13, and Unsnooze in 13 semibold;
 * a row opens nothing. Why one failed sits under it.
 */
@Composable
private fun Snoozed(
    questions: List<BotQuestion>,
    failures: Map<String, String>,
    modifier: Modifier = Modifier,
    onUnsnooze: (BotQuestion) -> Unit,
) {
    val heading = MaterialTheme.colorScheme.primary
    val faint = LocalMuted.current
    val radius = NuphosRadius.cardCorner
    Column(modifier.fillMaxWidth().padding(top = InboxMetrics.groupGap).testTag("inbox-snoozed")) {
        Text(stringResource(R.string.shell_inbox_snoozed), Modifier.padding(start = InboxMetrics.margin + 4.dp, end = InboxMetrics.margin, bottom = InboxMetrics.headerGap),
            style = IosText.footnote.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurfaceVariant)
        questions.forEachIndexed { index, question ->
            val shape = RoundedCornerShape(
                topStart = if (index == 0) radius else 0.dp, topEnd = if (index == 0) radius else 0.dp,
                bottomStart = if (index == questions.lastIndex) radius else 0.dp, bottomEnd = if (index == questions.lastIndex) radius else 0.dp,
            )
            Box(Modifier.fillMaxWidth().padding(horizontal = InboxMetrics.margin).clip(shape).background(LocalChatCanvas.current)) {
                Column(Modifier.fillMaxWidth().heightIn(min = InboxMetrics.rowHeight).padding(horizontal = InboxMetrics.inset),
                    verticalArrangement = Arrangement.Center) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(question.request.question, Modifier.weight(1f).testTag("inbox-snoozed-question"), style = IosText.subheadline,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        question.request.snoozedUntil?.let { runCatching { Instant.parse(it) }.getOrNull() }?.let {
                            Text(returnTime(it), style = IosText.footnote, color = faint, maxLines = 1)
                        }
                        Text(stringResource(R.string.shell_inbox_unsnooze),
                            Modifier.heightIn(min = 44.dp).clickable(role = Role.Button) { onUnsnooze(question) }.wrapContentHeight(Alignment.CenterVertically)
                                .testTag("inbox-unsnooze"),
                            style = IosText.footnote.copy(fontWeight = FontWeight.SemiBold), color = heading, maxLines = 1)
                    }
                    failures[question.id]?.let {
                        Text(stringResource(R.string.chats_question_send_failed, it), Modifier.padding(bottom = 8.dp).testTag("inbox-snoozed-failure"),
                            style = IosText.footnote, color = MaterialTheme.colorScheme.error)
                    }
                }
                if (index != questions.lastIndex) HorizontalDivider(Modifier.align(Alignment.BottomStart).padding(start = InboxMetrics.inset),
                    thickness = 0.5.dp, color = heading.copy(alpha = 0.08f))
            }
        }
    }
}
