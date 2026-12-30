package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.chat.AskedSecretCard
import ai.nuphos.android.voice.VoiceMic
import ai.nuphos.android.voice.VoiceRecordingBar
import ai.nuphos.android.voice.VoiceTurn
import ai.nuphos.android.voice.appendDictation
import ai.nuphos.android.voice.rememberFieldVoice
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Box
import ai.nuphos.android.ui.components.NuphosMenu
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.session.DISMISS_REASON_LIMIT
import ai.nuphos.android.session.SnoozePreset
import ai.nuphos.android.session.snoozeTimes
import java.time.Instant
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.runtime.remember
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Button
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.toMutableStateList
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.model.OnboardingConnectors
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.FormEntry
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.heightIn
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosRadius
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.res.stringResource

/**
 * An open question, in a Bot's chat or the Inbox, like Desktop's decision card: which agent asked,
 * the question and what the agent wrote to decide it from, each option an answer, and "Other…" to
 * type the answer in the card (in the Inbox, [answersInPlace], the text box is always there). A card
 * with several questions or any number of picks is a form ([QuestionForm]), sent once as [onForm]. An answer
 * wakes the agent that asked; no message is sent. A connect question opens the asking conversation's
 * credential picker ([onConnect]); a secret one, its secure input. [showsFrom] is off for the Bot's own
 * questions in its own chat. Snooze and Dismiss end the row of options (a form's footer), the same pill: Dismiss closes it
 * unanswered, in the Inbox with a reason for the agent ([asksReason]); Snooze, only in the Inbox, sets it
 * aside until one of [snoozeTimes]. Outside the Inbox, [ChatQuestionHead] leads the card instead (#2879).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BotQuestionCard(
    question: BotQuestion,
    onOpen: () -> Unit,
    onAnswer: (String) -> Unit,
    showsFrom: Boolean = true,
    onLink: ((String) -> Unit)? = null,
    /** Why the last answer could not be sent; the question is still open. */
    failure: String? = null,
    /** Chooses the asking conversation's credentials here, for an integration question; absent where it cannot. */
    onConnect: () -> Unit,
    /** A single question's text box is always on the card, rather than behind "Other…", as the Inbox shows it. */
    answersInPlace: Boolean = false,
    /** A several-question or multi-select card's answer, as its form builds it. */
    onForm: (JsonValue) -> Unit = {},
    /** Closes the question unanswered, with the reason typed when [asksReason]; absent where it cannot. */
    onDismiss: ((String?) -> Unit)? = null,
    asksReason: Boolean = false,
    /** Sets the question aside until a time; only the Inbox offers it. */
    onSnooze: ((Instant) -> Unit)? = null,
    /** Each option is a row led by its letter, as a Bot's inbox panel lists them. */
    lettered: Boolean = false,
) {
    // In a chat or a Task, #2879's head leads the card. The Inbox and a Bot's inbox panel, which answer in place or snooze, keep their own title.
    val chat = !answersInPlace && onSnooze == null
    val replies = cardReplies(question)
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("bot-question"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // iOS `raisedCard`: the raised surface, a hairline ring and a soft shadow, radius 14 (BotQuestionCard.swift:95-97).
        val shape = NuphosRadius.card
        Surface(shape = shape, color = questionCardColor(), border = BorderStroke(1.dp, questionHairline()),
            modifier = Modifier.fillMaxWidth().shadow(2.dp, shape, ambientColor = Color.Black.copy(alpha = 0.06f), spotColor = Color.Black.copy(alpha = 0.06f))) {
            Column(Modifier.padding(start = 16.dp, top = 14.dp, end = 16.dp, bottom = 10.dp)) {
                if (chat) ChatQuestionHead(question, showsFrom, onOpen, onLink)
                else {
                    // Who asked sits inside the card, as on iOS.
                    if (showsFrom) QuestionSourceRow(question, onOpen)
                    // Wrapped in full with no line limit, as on iOS (#6313).
                    Text(question.request.question, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.semantics { heading() }.testTag("bot-question-title"))
                    question.ownBody?.let { Spacer(Modifier.height(4.dp)); QuestionBody(question.id, it, onLink) }
                    QuestionFiles(question, Modifier.padding(top = 12.dp))
                }
                val desktop = question.request.desktop?.takeIf {
                    question.request.category == "computer" && it.display in 0..65535
                }
                if (desktop != null) {
                    val store = ai.nuphos.android.ui.LocalAgentStore.current
                    store.selectedTeam?.id?.let { teamId ->
                        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(desktop.title, style = MaterialTheme.typography.labelMedium)
                            ai.nuphos.android.desktop.QuestionDesktop(teamId, question.sessionId, desktop.display, desktop.deviceId, store)
                        }
                    }
                }
                // A long body's full-width "Show more" is its own 44dp of room above the answers, as on iOS (:92-93).
                val longBody = question.ownBody?.let(::isLongBody) == true
                Column(Modifier.padding(top = if (longBody) 0.dp else 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    val form = question.form
                    val secret = question.secretPart
                    // Asked for Dismiss's reason: the field under the row, and Dismiss is its send button.
                    var dismissing by rememberSaveable(question.id) { mutableStateOf(false) }
                    // Kept while the field is put away, so Dismiss again finds what was typed.
                    var reason by rememberSaveable(question.id) { mutableStateOf("") }
                    val asides: @Composable () -> Unit = {
                        SetAside(onDismiss, asksReason, onSnooze, dismissing) { dismissing = !dismissing }
                    }
                    if (form != null) QuestionForm(question.id, form, onForm, asides)
                    else if (replies != null && secret == null) QuestionOptions(question.id, DecisionQuestion(question.request.question, replies.map { it.second }),
                        question.typed, answersInPlace, onAnswer, asides, lettered)
                    else {
                        if (secret != null) AskedSecretCard(question, secret)
                        else if (question.signsInOnDesktop) QuestionDesktopSignIn()
                        else {
                            val own = question.personalCredentials?.map(::ownCredentialName)
                                ?.foldIndexed("") { index, all, name -> if (index == 0) name else stringResource(R.string.chats_question_credentials_and, all, name) }
                            OutlinedButton(onClick = onConnect, modifier = Modifier.testTag("bot-question-connect")) {
                                Text(own?.let { stringResource(R.string.chats_question_use_own, it) } ?: stringResource(R.string.chats_question_choose_credentials))
                            }
                        }
                        if (onDismiss != null || onSnooze != null) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { asides() }
                    }
                    if (dismissing && onDismiss != null) DismissReason(reason, { reason = it }, onDismiss)
                }
            }
        }
        if (failure != null) Text(stringResource(R.string.chats_question_send_failed, failure), Modifier.testTag("bot-question-failure"),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
}

/** A Bot's inbox panel shares its height with the Tasks and the keyboard: the card's body is the 14sp secondary text and its pills are 36 high. */
internal val LocalDenseQuestions = staticCompositionLocalOf { false }

/** iOS `Theme.raised` (`#FFFFFE` / `#242321`), the question card's surface. */
@Composable
internal fun questionCardColor(): Color =
    if (MaterialTheme.colorScheme.surface.luminance() < 0.5f) Color(0xFF242321) else Color(0xFFFFFFFE)

/** iOS `Theme.hairline`: the heading colour at 8%. */
@Composable
internal fun questionHairline(): Color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)

/** An own credential's name on its card, as the onboarding tour names it ("Google Drive"); an id the table lacks as sent. */
internal fun ownCredentialName(id: String): String = OnboardingConnectors.tool(id)?.title ?: id

/** More than about four lines of text, as #2879 cuts the body: shown collapsed until asked for. */
internal fun isLongBody(text: String): Boolean = text.trim().lines().size > 4 || text.length > 240

/** In place of the connect button on a question that signs in to a custom MCP server, in the Inbox and a Bot's chat. */
@Composable
internal fun QuestionDesktopSignIn() = Text(stringResource(R.string.chats_question_desktop_sign_in),
    Modifier.testTag("bot-question-desktop-sign-in"), style = IosText.subheadline, color = NuphosTheme.colors.textSecondary)

/** One (label, reply) per option, possibly none; null for a secret or a connection, answered in their own way, or a sign-in on Desktop. */
internal fun cardReplies(question: BotQuestion): List<Pair<String, String>>? {
    val request = question.request
    if (request.secretName != null || question.connectable || question.signsInOnDesktop) return null
    return request.options.orEmpty().filter { it.isNotBlank() }.map { it to it }
}

/**
 * One single-choice question's options, as Desktop's `DecisionOptions`: each option answers it, and
 * "Other…", for the answer in words, ends one wrapping row of the same pill (in the Inbox,
 * [answersInPlace], the text box is already there), then "Send answer" for those words.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun QuestionOptions(
    id: String,
    question: DecisionQuestion,
    typed: Boolean,
    answersInPlace: Boolean,
    onAnswer: (String) -> Unit,
    /** Ends the row: Snooze and Dismiss. */
    trailing: @Composable () -> Unit,
    lettered: Boolean = false,
    /** Gives the text box a microphone, in the Inbox. */
    voice: VoiceTurn? = null,
) {
    // What is typed, and whether the box is open, outlive a rotation or the process, as the composer's draft does.
    var words by rememberSaveable(id, question) { mutableStateOf("") }
    // As iOS: "Other…" opens the box; with no option to pick, the box is all there is.
    var open by rememberSaveable(id, question) { mutableStateOf(typed && question.options.isNullOrEmpty()) }
    val answer = words.trim()
    // Send, from its button or the keyboard's return key.
    val send = { if (answer.isNotEmpty()) onAnswer(answer) }
    val aboveKeyboard = rememberAboveKeyboard()
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (lettered) Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            question.options.orEmpty().forEachIndexed { index, option -> LetteredOption(index, option) { onAnswer(option) } }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!lettered) question.options.orEmpty().forEach { option ->
                QuestionPill(option, checked = null, Modifier.testTag("bot-question-option")) { onAnswer(option) }
            }
            if (typed && !question.options.isNullOrEmpty() && (answersInPlace || !open)) QuestionPill(
                stringResource(R.string.chats_question_other),
                checked = null, Modifier.testTag("bot-question-other"), on = open,
            ) { open = !open }
            trailing()
        }
        // One line, so the return key sends, as iOS's: a multi-line box takes it as a new line (#5112).
        if (open) AnswerField(words, { words = it }, stringResource(R.string.chats_question_your_answer),
            Modifier.then(aboveKeyboard.field), sendLabel = stringResource(R.string.chats_question_send_answer),
            onSend = send, sendModifier = aboveKeyboard.buttons.testTag("bot-question-send"), voice = voice)
    }
}

/**
 * A multi-select question, or several, as one form (#5257): each question picks its options or
 * "Other" with its words under them, numbered when there are several, and one footer ends the card:
 * Snooze and Dismiss, then "Answer N more" until every question is answered, and Send.
 */
/** A form's entries, kept across a rotation; keyed on the questions too: an agent can correct an open card, keeping its id. */
@Composable
internal fun rememberFormEntries(id: String, questions: List<DecisionQuestion>): SnapshotStateList<FormEntry> =
    rememberSaveable(id, questions, saver = formSaver) { questions.map { FormEntry.start(it) }.toMutableStateList() }

@Composable
private fun QuestionForm(
    id: String,
    questions: List<DecisionQuestion>,
    onForm: (JsonValue) -> Unit,
    /** Leads the footer: Snooze and Dismiss. */
    asides: @Composable () -> Unit,
) {
    val entries = rememberFormEntries(id, questions)
    // 16 above the footer, as iOS (:173).
    Column {
        QuestionFormBody(questions, entries, onForm)
        QuestionFormFooter(entries, onForm, asides, Modifier.padding(top = 16.dp))
    }
}

/**
 * A multi-select question, or several, as one form (#5257): each question picks its options or
 * "Other" with its words under them, numbered when there are several.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun QuestionFormBody(questions: List<DecisionQuestion>, entries: SnapshotStateList<FormEntry>, onForm: (JsonValue) -> Unit, voice: VoiceTurn? = null) {
    // Send, from a field's return key, once every question is answered. It waits for a take to end, whose words are
    // not in [entries] yet, whichever box it is for.
    val send = { if (voice?.free != false && BotQuestion.unanswered(entries) == 0) onForm(BotQuestion.formAnswer(entries.toList())) }
    val aboveKeyboard = rememberAboveKeyboard()
    // 24dp between questions, 12 under a question's head, 10 above its words, as iOS (:170-183, :208).
    Column {
        questions.forEachIndexed { index, item ->
            val entry = entries[index]
            Column(Modifier.padding(top = if (index > 0) 24.dp else 0.dp)) {
                if (questions.size > 1) {
                    FormQuestionHead(index, item, entry.answered)
                    Spacer(Modifier.height(12.dp))
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    item.options.orEmpty().forEach { option ->
                        QuestionPill(option, checked = option in entry.picked, Modifier.testTag("bot-question-option")) {
                            entries[index] = entries[index].toggle(option, item.multiSelect == true)
                        }
                    }
                    // With nothing to pick, the question is its field alone.
                    if (!item.options.isNullOrEmpty()) {
                        QuestionPill(stringResource(if (entry.other) R.string.chats_question_other_picked else R.string.chats_question_other),
                            checked = entry.other, Modifier.testTag("bot-question-other")) { entries[index] = entries[index].toggleOther() }
                    }
                }
                if (entry.other) {
                    Spacer(Modifier.height(10.dp))
                    // No send arrow of its own: return sends the card, once it is complete.
                    AnswerField(entry.words, { entries[index] = entries[index].copy(words = it) },
                        stringResource(R.string.chats_question_your_answer), Modifier.then(aboveKeyboard.field), onKey = { send() }, voice = voice)
                }
            }
        }
    }
}

/** A form's footer: Snooze and Dismiss, then "Answer N more" until every question is answered, and Send. */
@Composable
internal fun QuestionFormFooter(entries: SnapshotStateList<FormEntry>, onForm: (JsonValue) -> Unit, asides: @Composable () -> Unit, modifier: Modifier = Modifier, voice: VoiceTurn? = null) {
    val left = BotQuestion.unanswered(entries)
    // As the return key, it waits for a take to end.
    val ready = left == 0 && voice?.free != false
    val send = { if (ready) onForm(BotQuestion.formAnswer(entries.toList())) }
    val aboveKeyboard = rememberAboveKeyboard()
    Row(modifier.fillMaxWidth().then(aboveKeyboard.buttons), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        asides()
        Spacer(Modifier.weight(1f))
        // Disabled, it counts what is left on the sunken fill; a tap on it does nothing.
        Button(
            onClick = send,
            enabled = ready,
            modifier = Modifier.heightIn(min = 44.dp).testTag("bot-question-send"),
            shape = RoundedCornerShape(9.dp),
            colors = formSendColors(),
            border = if (ready) null else BorderStroke(1.dp, questionHairline()),
            // iOS QuestionFooter (:226-234): 15 semibold, 18 at the sides once it sends, 16 while it counts.
            contentPadding = PaddingValues(horizontal = if (left == 0) 18.dp else 16.dp),
        ) {
            Text(if (left == 0) stringResource(R.string.send)
                else pluralStringResource(R.plurals.chats_question_answer_more, left, left), style = sendStyle, maxLines = 1)
        }
    }
}

/**
 * A form question's head when there are several: a numbered ring, a filled check once answered, the
 * question, and "Choose any" for a multi-select.
 */
@Composable
private fun FormQuestionHead(index: Int, question: DecisionQuestion, answered: Boolean) {
    val heading = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(verticalAlignment = Alignment.CenterVertically) {
        val marker = Modifier.size(20.dp).testTag("bot-question-marker").semantics { selected = answered }
        if (answered) Box(marker.background(heading, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Check, null, Modifier.size(12.dp), tint = MaterialTheme.colorScheme.surface)
        } else Box(marker.border(1.5.dp, heading.copy(alpha = 0.28f), CircleShape), contentAlignment = Alignment.Center) {
            Text("${index + 1}", color = muted, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, lineHeight = 11.sp)
        }
        Spacer(Modifier.width(10.dp))
        Text(question.question, Modifier.weight(1f), color = heading, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        if (question.multiSelect == true) Text(stringResource(R.string.chats_question_choose_any), Modifier.padding(start = 8.dp),
            color = muted, fontSize = 13.sp)
    }
}

/** The form's ink Send; disabled, iOS's sunken fill (secondaryContainer is its colour) and muted words. */
@Composable
private fun formSendColors() = ButtonDefaults.buttonColors(
    containerColor = MaterialTheme.colorScheme.onSurface, contentColor = MaterialTheme.colorScheme.surface,
    disabledContainerColor = MaterialTheme.colorScheme.secondaryContainer, disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
)

/** A form's entries kept by [rememberSaveable]: three values each, which a Bundle holds. */
@Suppress("UNCHECKED_CAST")
internal val formSaver = listSaver<SnapshotStateList<FormEntry>, Any>(
    save = { entries -> entries.flatMap { listOf(ArrayList(it.picked), it.other, it.words) } },
    restore = { values ->
        values.chunked(3).map { (picked, other, words) ->
            FormEntry(picked as List<String>, other as Boolean, words as String)
        }.toMutableStateList()
    },
)

/**
 * Snooze and Dismiss, the same pill as the options. Snooze opens its preset times; Dismiss either closes
 * the question at once, or first asks for an optional reason for the agent ([onAskReason]).
 */
@Composable
internal fun SetAside(onDismiss: ((String?) -> Unit)?, asksReason: Boolean, onSnooze: ((Instant) -> Unit)?, dismissing: Boolean = false, onAskReason: () -> Unit) {
    if (onSnooze != null) Box {
        var menu by remember { mutableStateOf(false) }
        QuestionPill(stringResource(R.string.chats_question_snooze), checked = null, Modifier.testTag("bot-question-snooze")) { menu = true }
        NuphosMenu(menu, { menu = false }) {
            snoozeTimes().forEach { (preset, until) ->
                NuphosMenuItem(text = stringResource(when (preset) {
                    SnoozePreset.Hour -> R.string.chats_question_snooze_hour
                    SnoozePreset.Tomorrow -> R.string.chats_question_snooze_tomorrow
                    SnoozePreset.NextMonday -> R.string.chats_question_snooze_monday
                }), onClick = { menu = false; onSnooze(until) }, modifier = Modifier.testTag("bot-question-snooze-time"))
            }
        }
    }
    if (onDismiss != null) QuestionPill(stringResource(R.string.chats_question_dismiss), checked = null, Modifier.testTag("bot-question-dismiss"), on = dismissing) {
        if (asksReason) onAskReason() else onDismiss(null)
    }
}

/** Dismiss's optional reason for the agent, under the row; its arrow dismisses with it, and the Dismiss pill puts it away. */
@Composable
internal fun DismissReason(reason: String, onReason: (String) -> Unit, onDismiss: (String?) -> Unit, modifier: Modifier = Modifier) {
    val aboveKeyboard = rememberAboveKeyboard()
    // One line, and return dismisses with it, as iOS's (#5112). The field takes no more than the server keeps.
    AnswerField(reason, { onReason(it.take(DISMISS_REASON_LIMIT)) }, stringResource(R.string.chats_question_dismiss_reason),
        modifier.then(aboveKeyboard.field), optional = true, tag = "bot-question-dismiss-reason",
        sendLabel = stringResource(R.string.chats_question_dismiss), onSend = { onDismiss(reason) },
        sendModifier = aboveKeyboard.buttons.testTag("bot-question-dismiss-send"))
}

/**
 * iOS `AnswerField`: the words on a one-line capsule (radius 22, 44 high, 16 at the sides, a faint ring), and, when
 * it sends ([onSend]), a 44 circle of ink with an arrow up at its end. [optional] sends empty too; [onKey] is the
 * return key of a field with no arrow of its own. With [voice] it has the composer's microphone before the arrow, and
 * the recording bar in place of the words while it listens; the transcript goes after the words. Only an arrow sends.
 */
@Composable
internal fun AnswerField(
    words: String,
    onWords: (String) -> Unit,
    prompt: String,
    modifier: Modifier = Modifier,
    optional: Boolean = false,
    tag: String = "bot-question-answer",
    sendLabel: String = "",
    onSend: (() -> Unit)? = null,
    sendModifier: Modifier = Modifier,
    onKey: (() -> Unit)? = null,
    voice: VoiceTurn? = null,
) {
    val dictation = voice?.let {
        rememberFieldVoice(it, ai.nuphos.android.ui.LocalAgentStore.current.selectedTeam?.id, enabled = true) { said ->
            onWords(appendDictation(words, said))
            true
        }
    }
    val ink = MaterialTheme.colorScheme.onSurface
    val canvas = ai.nuphos.android.ui.theme.LocalChatCanvas.current
    val ready = optional || words.isNotBlank()
    val submit = { if (onSend != null && ready) onSend() else onKey?.invoke() }
    // The bar's arrow sends once the transcript is among the words.
    var voiceSendRequested by remember(voice) { mutableStateOf(false) }
    LaunchedEffect(voiceSendRequested) {
        if (voiceSendRequested) {
            voiceSendRequested = false
            submit()
        }
    }
    Row(modifier.fillMaxWidth().heightIn(min = 44.dp).background(canvas, RoundedCornerShape(22.dp))
        .border(1.dp, ai.nuphos.android.ui.theme.LocalMuted.current.copy(alpha = 0.3f), RoundedCornerShape(22.dp)),
        verticalAlignment = Alignment.CenterVertically) {
        if (dictation?.input?.active == true) {
            Box(Modifier.weight(1f).padding(horizontal = 6.dp)) {
                VoiceRecordingBar(dictation.input, canSend = true, taskComposer = true, onSendReady = { voiceSendRequested = true })
            }
            return@Row
        }
        Box(Modifier.weight(1f).padding(start = 16.dp, end = if (onSend == null && voice == null) 16.dp else 8.dp, top = 11.dp, bottom = 11.dp)) {
            if (words.isEmpty()) Text(prompt, fontSize = 16.sp, color = ai.nuphos.android.ui.theme.LocalMuted.current, maxLines = 1)
            androidx.compose.foundation.text.BasicTextField(words, onWords, Modifier.fillMaxWidth().testTag(tag),
                textStyle = androidx.compose.ui.text.TextStyle(color = ink, fontSize = 16.sp),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(ink), singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { submit() }))
        }
        if (voice != null && dictation != null) Box(Modifier.padding(end = 6.dp)) {
            VoiceMic(enabled = voice.free, taskComposer = true) { voice.start(dictation) }
        }
        if (onSend != null) Surface(onClick = onSend, enabled = ready, shape = CircleShape, color = ink,
            modifier = sendModifier.size(44.dp).semantics { contentDescription = sendLabel }) {
            Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
                Icon(androidx.compose.ui.res.painterResource(R.drawable.composer_lucide_arrow_up), null, Modifier.size(17.dp),
                    tint = canvas.copy(alpha = if (ready) 1f else 0.4f))
            }
        }
    }
}

/** iOS Send: 15 semibold. */
internal val sendStyle = IosText.subheadline.copy(fontWeight = FontWeight.SemiBold)

/** A text field's modifier, and its buttons' below it: they stay above the keyboard as it opens on a short screen. */
internal class AboveKeyboard(val field: Modifier, val buttons: Modifier)

@Composable
internal fun rememberAboveKeyboard(): AboveKeyboard {
    val requester = remember { BringIntoViewRequester() }
    var typing by remember { mutableStateOf(false) }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(typing, keyboard) { if (typing && keyboard > 0) requester.bringIntoView() }
    return AboveKeyboard(Modifier.onFocusChanged { typing = it.isFocused }, Modifier.bringIntoViewRequester(requester))
}

/**
 * An option, the same pill for every one as Paper draws it: the raised surface with a hairline ring
 * and a soft shadow, radius 9, hugging its words. [checked], it is picked rather than sent: a check
 * once picked.
 */
@Composable
internal fun QuestionPill(title: String, checked: Boolean?, modifier: Modifier, on: Boolean = false, onClick: () -> Unit) {
    // iOS QuestionPillLabel (:313-327): 15, 14/9 padding, 44 high, a 14 check, a hairline ring and a soft shadow.
    val shape = RoundedCornerShape(9.dp)
    // Its box is open (Other… while typing, Dismiss while asking for the reason): the sunken fill, as iOS `on`.
    Surface(onClick = onClick, shape = shape, color = if (on) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, questionHairline()),
        modifier = modifier.shadow(2.dp, shape, ambientColor = Color.Black.copy(alpha = 0.04f), spotColor = Color.Black.copy(alpha = 0.06f))
            .semantics { if (checked != null) selected = checked else if (on) selected = true }) {
        val dense = LocalDenseQuestions.current
        Row(Modifier.heightIn(min = if (dense) 36.dp else 44.dp).padding(horizontal = if (dense) 12.dp else 14.dp, vertical = if (dense) 6.dp else 9.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (checked == true) Icon(Icons.Filled.Check, null, Modifier.size(14.dp))
            Text(title, style = if (dense) IosText.footnote else IosText.subheadline)
        }
    }
}

/** The letter that leads an option's row: A to Z, then the row's number. */
internal fun optionLetter(index: Int): String = if (index < 26) ('A' + index).toString() else (index + 1).toString()

/** An option as a full-width row led by its letter; a tap answers, as a pill does. */
@Composable
private fun LetteredOption(index: Int, title: String, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surface, border = BorderStroke(1.dp, questionHairline()),
        modifier = Modifier.fillMaxWidth().testTag("bot-question-option")) {
        Row(Modifier.heightIn(min = 44.dp).padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            // At least 20 square: the letter's own line is 13sp, so a large font grows the badge and never cuts the letter.
            Box(Modifier.defaultMinSize(20.dp, 20.dp).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), RoundedCornerShape(4.dp)), contentAlignment = Alignment.Center) {
                Text(optionLetter(index), fontSize = 11.sp, lineHeight = 13.sp, fontWeight = FontWeight.Medium)
            }
            Text(title, style = IosText.subheadline)
        }
    }
}
