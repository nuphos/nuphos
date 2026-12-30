package ai.nuphos.android.ui.inbox

import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.ui.graphics.Color
import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.ui.chat.AskedSecretCard
import ai.nuphos.android.ui.chats.DismissReason
import ai.nuphos.android.ui.chats.QuestionBox
import ai.nuphos.android.ui.chats.QuestionBodyFull
import ai.nuphos.android.ui.chats.QuestionFiles
import ai.nuphos.android.ui.chats.QuestionFormBody
import ai.nuphos.android.ui.chats.QuestionFormFooter
import ai.nuphos.android.ui.chats.QuestionOptions
import ai.nuphos.android.ui.chats.QuestionSourceRow
import ai.nuphos.android.ui.chats.SetAside
import ai.nuphos.android.ui.chats.QuestionDesktopSignIn
import ai.nuphos.android.ui.chats.cardReplies
import ai.nuphos.android.ui.chats.ownCredentialName
import ai.nuphos.android.ui.chats.rememberFormEntries
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import ai.nuphos.android.voice.VoiceTurn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant

/** iOS `InboxQuestionView`'s numbers, on iPhone. */
private object DetailMetrics {
    /** The sides of the page; the top is right under the bar. */
    val margin = 20.dp
    val bottom = 16.dp
    /** The one-tap options and a form's footer sit at the bottom, 12 under the scroll. */
    val barTop = 12.dp
    val titleTop = 10.dp
    val bodyTop = 18.dp
    val answersTop = 24.dp
    val failureTop = 12.dp
    val reasonTop = 10.dp
}

/**
 * The Inbox's one question, as iOS's `InboxQuestionView` on iPhone: a bar with back and an arrow that opens the
 * asking conversation, then who asked, the question at 22 and what the agent wrote, all on the canvas. A one-tap
 * question's answers are pinned at the bottom; a form's questions scroll and its footer is pinned, above the keyboard.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun InboxQuestionDetail(
    question: BotQuestion,
    failure: String?,
    onBack: () -> Unit,
    onOpen: () -> Unit,
    onAnswer: (String) -> Unit,
    onForm: (JsonValue) -> Unit,
    onConnect: () -> Unit,
    onDismiss: (String?) -> Unit,
    onSnooze: (Instant) -> Unit,
    onLink: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val form = question.form
    val secret = question.secretPart
    val replies = cardReplies(question)
    val choices = form != null || (replies != null && secret == null)
    val instant = form == null && choices
    var box by rememberSaveable(question.id, question.request.question, replies) { mutableStateOf<QuestionBox?>(null) }
    val dismissing = box == QuestionBox.Reason
    var reason by rememberSaveable(question.id) { mutableStateOf("") }
    val entries = rememberFormEntries(question.id, form.orEmpty())
    // One recording at a time on the page; a question corrected under its id starts over, as its words do. Never for a credential.
    val voice = remember(question.id, question.request.question, replies, form) { VoiceTurn() }
        .takeIf { question.request.category != "credential" }
    val open = { voice?.cancel(); onOpen() }
    val asides: @Composable () -> Unit = { SetAside(onDismiss, onSnooze, dismissing) { box = QuestionBox.Reason.takeUnless { dismissing } } }
    val reasonField: @Composable () -> Unit = {
        if (dismissing) DismissReason(reason, { reason = it }, onDismiss, Modifier.padding(top = DetailMetrics.reasonTop).bleed(4.dp))
    }
    val answers: @Composable () -> Unit = {
        if (replies != null && secret == null && form == null) {
            QuestionOptions(question.id, DecisionQuestion(question.request.question, replies.map { it.second }),
                question.typed, true, onAnswer, box, { box = it }, asides, voice = voice)
            reasonField()
        }
    }

    // Home hides its top bar for this page but keeps the floating tab bar: the page starts under the status bar and
    // ends above the tab bar (LocalNuphosChromeInsets), as iOS's safe area places InboxQuestionView.
    Column(modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).padding(LocalNuphosChromeInsets.current)
        .imePadding().testTag("inbox-detail")) {
        DetailBar(question.title, onBack, open)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())
            .padding(start = DetailMetrics.margin, end = DetailMetrics.margin, bottom = DetailMetrics.bottom)) {
            Row(verticalAlignment = Alignment.CenterVertically) { QuestionSourceRow(question, open, prominent = false) }
            if (secret == null) DetailTitle(question)
            question.ownBody?.let { QuestionBodyFull(it, onLink, Modifier.padding(top = DetailMetrics.bodyTop)) }
            QuestionFiles(question, Modifier.padding(top = DetailMetrics.bodyTop))
            DetailComputer(question)
            if (!instant) Column(Modifier.padding(top = DetailMetrics.answersTop)) {
                if (form != null) QuestionFormBody(form, entries, onForm, voice)
                else Column {
                    if (secret != null) AskedSecretCard(question, secret)
                    else if (question.signsInOnDesktop) QuestionDesktopSignIn()
                    else ConnectButton(question, onConnect)
                    FlowRow(Modifier.padding(top = DetailMetrics.failureTop), horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)) { asides() }
                    reasonField()
                }
            }
            if (failure != null) Row(Modifier.padding(top = DetailMetrics.failureTop).testTag("bot-question-failure"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.error)
                Text(stringResource(R.string.chats_question_send_failed, failure), style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error)
            }
        }
        if (choices) Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background)
            .padding(start = DetailMetrics.margin, end = DetailMetrics.margin, top = DetailMetrics.barTop)) {
            if (form != null) {
                QuestionFormFooter(entries, onForm, asides, voice = voice)
                reasonField()
            } else answers()
            // The bottom bar rests on the canvas down to the screen's edge, 16 above it as the scroll's end; a pill's touch
            // box is 4 taller than its 44 high face, so 2 of the 16 are already below it.
            Box(Modifier.height(DetailMetrics.bottom - 2.dp))
        }
    }
}

/** The pushed page's bar: back at the left, and at the right the arrow that opens the asking conversation ("Open <title>"). */
@Composable
private fun DetailBar(title: String, onBack: () -> Unit, onOpen: () -> Unit) {
    ai.nuphos.android.ui.components.NuphosTopBar(background = Color.Transparent, windowInsets = WindowInsets(0),
        navigation = { ai.nuphos.android.ui.components.NuphosBackButton(onClick = onBack, contentDescription = stringResource(R.string.chat_back), modifier = Modifier.testTag("inbox-back")) },
        actions = {
            ai.nuphos.android.ui.components.NuphosHeaderButton(R.drawable.inbox_lucide_arrow_up_right, onClick = onOpen,
                contentDescription = stringResource(R.string.chats_file_open, title), modifier = Modifier.testTag("inbox-open"))
        }) {}
}

/** iOS `InboxQuestionView`'s title at 22: semibold, -0.2 tracking, spaced by 3, wrapped in full with no line limit (#6313). */
@Composable
private fun DetailTitle(question: BotQuestion) {
    Text(question.request.question,
        Modifier.padding(top = DetailMetrics.titleTop).fillMaxWidth().semantics { heading() }.testTag("bot-question-title"),
        style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, lineHeight = 28.sp),
        color = MaterialTheme.colorScheme.onSurface)
}

/** A computer question's live view, 18 under what came before it, as in a card. */
@Composable
private fun DetailComputer(question: BotQuestion) {
    val desktop = question.request.desktop?.takeIf { question.request.category == "computer" && it.display in 0..65535 } ?: return
    val store = ai.nuphos.android.ui.LocalAgentStore.current
    store.selectedTeam?.id?.let { teamId ->
        Column(Modifier.padding(top = DetailMetrics.bodyTop), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(desktop.title, style = MaterialTheme.typography.labelMedium)
            ai.nuphos.android.desktop.QuestionDesktop(teamId, question.sessionId, desktop.display, desktop.deviceId, store)
        }
    }
}

/** iOS `QuestionConnect(height 50, size 16, fill)`: the one ink capsule across the page. */
@Composable
private fun ConnectButton(question: BotQuestion, onConnect: () -> Unit) {
    val own = question.personalCredentials?.map(::ownCredentialName)
        ?.foldIndexed("") { index, all, name -> if (index == 0) name else stringResource(R.string.chats_question_credentials_and, all, name) }
    Box(Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(CircleShape).background(MaterialTheme.colorScheme.onSurface)
        .clickable(onClick = onConnect).testTag("bot-question-connect"), contentAlignment = Alignment.Center) {
        Text(own?.let { stringResource(R.string.chats_question_use_own, it) } ?: stringResource(R.string.chats_question_choose_credentials),
            Modifier.padding(horizontal = 20.dp), fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
            color = ai.nuphos.android.ui.theme.LocalChatCanvas.current)
    }
}

/** iOS `.padding(.horizontal, -4)`: as wide as the page's margins allow plus [by] each side. */
private fun Modifier.bleed(by: androidx.compose.ui.unit.Dp): Modifier = layout { measurable, constraints ->
    val extra = (by * 2).roundToPx()
    val placeable = measurable.measure(constraints.copy(minWidth = constraints.maxWidth + extra, maxWidth = constraints.maxWidth + extra))
    layout(constraints.maxWidth, placeable.height) { placeable.place(-by.roundToPx(), 0) }
}
