package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.voice.VoiceTurn
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.AskedSecretCard
import ai.nuphos.android.ui.chat.SecretCardState
import ai.nuphos.android.ui.components.*
import ai.nuphos.android.ui.theme.*
import androidx.compose.foundation.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant

internal val BotQuestion.summary: String?
    get() {
        var code = false
        for (line in ownBody.orEmpty().lineSequence()) {
            val s = line.trim()
            if (s.startsWith("```")) { code = !code; continue }
            if (code || s.startsWith('#') || s.startsWith('|') || s.startsWith("![")) continue
            val plain = s.replace(Regex("""\[([^]]+)]\([^)]+\)"""), "$1").replace("**", "").replace("`", "")
            if (plain.any { it.isLetterOrDigit() }) return plain
        }
        return request.question.substringAfter("? ", "").takeIf { it.isNotBlank() }
    }

@Composable
internal fun BotQuestion.kindLabel(): String? = when {
    request.desktop != null -> stringResource(R.string.decision_computer_turn)
    secretPart != null -> stringResource(R.string.decision_secret_needed)
    connectable || signsInOnDesktop -> stringResource(R.string.decision_connection_needed)
    else -> null
}

@Composable
private fun Primary(text: String, modifier: Modifier, enabled: Boolean = true, click: () -> Unit) {
    NuphosFilledButton(onClick = click, enabled = enabled, modifier = modifier.heightIn(min = 48.dp),
        shape = RoundedCornerShape(11.dp), contentPadding = PaddingValues(12.dp, 10.dp),
        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.onSurface,
            contentColor = MaterialTheme.colorScheme.surface)) {
        Text(text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun Choice(label: String, checked: Boolean, multi: Boolean, click: () -> Unit) {
    val ink = MaterialTheme.colorScheme.onSurface
    Surface(shape = RoundedCornerShape(12.dp), color = questionCardColor(),
        border = BorderStroke(if (checked) 2.dp else 1.dp, if (checked) ink else questionHairline())) {
        Row(Modifier.fillMaxWidth().clickable(role = if (multi) Role.Checkbox else Role.RadioButton, onClick = click)
            .testTag("bot-question-option").semantics { selected = checked }.heightIn(min = 54.dp).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(when {
                multi && checked -> Icons.Default.CheckBox
                multi -> Icons.Default.CheckBoxOutlineBlank
                checked -> Icons.Default.RadioButtonChecked
                else -> Icons.Default.RadioButtonUnchecked
            }, null, Modifier.size(22.dp), tint = if (checked) ink else LocalMuted.current)
            Text(label, Modifier.weight(1f), fontSize = 16.sp, fontWeight = if (checked) FontWeight.SemiBold else FontWeight.Normal)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DecisionSheet(onClose: () -> Unit, content: @Composable () -> Unit) {
    ModalBottomSheet(onDismissRequest = onClose, dragHandle = null, containerColor = LocalChatCanvas.current,
        modifier = Modifier.statusBarsPadding().padding(top = 8.dp),
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        content()
    }
}

@Composable
internal fun DecisionPage(
    q: BotQuestion, onClose: () -> Unit, onOpen: () -> Unit, onLink: ((String) -> Unit)?,
    onAnswer: (String) -> Unit, onForm: (JsonValue) -> Unit, onConnect: () -> Unit,
    onDismiss: ((String?) -> Unit)?, onLater: ((Instant?) -> Unit)?,
    showSource: Boolean = true, position: String? = null, onSkip: (() -> Unit)? = null,
    failure: String? = null, askReason: Boolean = false, inInbox: Boolean = false,
    secretInput: SecretCardState? = null,
) {
    val req = q.request
    val items = q.form ?: listOf(DecisionQuestion(req.question, req.options))
    val entries = rememberSaveable(q.id, items, saver = formSaver) { items.map { FormEntry.start(it) }.toMutableStateList() }
    var step by rememberSaveable(q.id, items) { mutableIntStateOf(0) }
    var editing by rememberSaveable(q.id, items) { mutableStateOf(false) }
    val review = step == items.size
    val index = step.coerceAtMost(items.lastIndex)
    // The Inbox has no composer. Never dictate a credential or a dismissal reason.
    val voice = if (inInbox && req.category != "credential") remember(q.id, items, step) { VoiceTurn() } else null
    DisposableEffect(voice) { onDispose { voice?.cancel() } }
    val item = items[index]
    val entry = entries[index]
    val multi = item.multiSelect == true
    val computer = req.desktop
    val isSecret = q.secretPart != null
    val isConnect = q.connectable || q.signsInOnDesktop
    val skipReply = req.options.orEmpty().firstOrNull { computer != null && onSkip != null && it.trim().equals("Skip", true) }
    var menu by remember { mutableStateOf(false) }
    var later by remember { mutableStateOf(false) }
    var dismiss by remember { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    fun submitReason() {
        dismiss = false
        onDismiss?.invoke(reason.trim().ifEmpty { null })
    }
    fun forward() {
        voice?.cancel()
        if (review || items.size == 1) {
            if (!entries.all { it.answered }) return
            if (q.form != null) onForm(BotQuestion.formAnswer(entries.toList()))
            else if (entry.other) onForm(entry.answer)
            else onAnswer(entry.picked.single())
        } else if (entry.answered) {
            step = if (editing) items.size else step + 1
            editing = false
        }
    }
    val title = when {
        computer != null -> stringResource(R.string.decision_computer)
        isSecret -> stringResource(R.string.decision_secret)
        isConnect -> stringResource(R.string.decision_connect)
        review -> stringResource(R.string.decision_review)
        items.size > 1 -> stringResource(R.string.decision_position, index + 1, items.size)
        else -> stringResource(R.string.decision_question)
    }
    val ink = MaterialTheme.colorScheme.onSurface
    val muted = LocalMuted.current
    val heading = item.question.substringBefore("? ").let { if (it == item.question) it else "$it?" }
    val context = item.question.substringAfter("? ", "").ifBlank { if (items.size == 1 && req.category != "approval") q.summary.orEmpty() else "" }
    Box {
        Column(Modifier.fillMaxWidth().imePadding().testTag("decision-sheet")) {
            NuphosSheetHeader(title, onClose = onClose, closeContentDescription = stringResource(R.string.decision_close), actions = {
                Box {
                    NuphosIconButton(onClick = { menu = true }, contentDescription = stringResource(R.string.decision_more)) {
                        Icon(Icons.Default.MoreHoriz, null, tint = it)
                    }
                    NuphosMenu(menu, { menu = false }) {
                        if (skipReply != null) NuphosMenuItem(stringResource(R.string.decision_skip_login), { menu = false; onAnswer(skipReply) })
                        if (onLater != null) {
                            if (req.snoozed(Instant.now())) NuphosMenuItem(stringResource(R.string.decision_unsnooze), { menu = false; onLater(null) })
                            else NuphosMenuItem(stringResource(R.string.chats_question_snooze), { menu = false; later = true })
                        }
                        if (onDismiss != null) NuphosMenuItem(stringResource(R.string.chats_question_dismiss), {
                            menu = false
                            voice?.cancel()
                            if (askReason) dismiss = true else onDismiss(null)
                        })
                    }
                }
            })
            if (position != null) Text(position, Modifier.align(Alignment.CenterHorizontally).padding(bottom = 5.dp),
                color = muted, fontSize = 12.sp, lineHeight = 14.sp)
            key(step) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)
                    .padding(top = 6.dp, bottom = 22.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (showSource) QuestionSourceRow(q, onOpen)
                    Text(if (review) stringResource(R.string.decision_confirm) else heading,
                        Modifier.fillMaxWidth().testTag("decision-title").semantics { heading() }, fontSize = 20.sp, lineHeight = 25.sp,
                        fontWeight = FontWeight.Bold, color = ink)
                    if (!review && (multi || context.isNotEmpty())) Text(listOfNotNull(if (multi) stringResource(R.string.decision_choose_any) else null,
                        context.takeIf { it.isNotBlank() }).joinToString(" "), color = MaterialTheme.colorScheme.secondary, fontSize = 15.sp, lineHeight = 20.sp)
                    Spacer(Modifier.height(1.dp))
                    if (review) {
                        items.forEachIndexed { i, question ->
                            val e = entries[i]
                            Surface(shape = RoundedCornerShape(12.dp), color = questionCardColor(), border = BorderStroke(1.dp, questionHairline())) {
                                Row(Modifier.fillMaxWidth().clickable { editing = true; step = i }.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(question.question.split("? ").let { if (it.size == 1) it.first() else it.first()+"?" }, fontSize = 13.sp, color = muted)
                                        Text(if (e.other) e.words.trim() else e.picked.joinToString(", "),
                                            fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                    Icon(Icons.Default.ChevronRight, null, tint = muted)
                                }
                            }
                        }
                    } else {
                        if (computer != null) {
                            val store = LocalAgentStore.current
                            store.selectedTeam?.id?.let { team ->
                                ai.nuphos.android.desktop.QuestionDesktop(team, q.sessionId, computer.display, computer.deviceId, store)
                            }
                        }
                        when {
                            isSecret -> AskedSecretCard(q, requireNotNull(q.secretPart), secretInput)
                            q.signsInOnDesktop -> QuestionDesktopSignIn()
                            isConnect -> Text(q.personalCredentials?.joinToString { ownCredentialName(it) } ?: req.providers.orEmpty().joinToString(), color = ink)
                            else -> {
                                if (computer == null) item.options.orEmpty().forEach { raw ->
                                    Choice(raw, !entry.other && raw in entry.picked, multi) {
                                        entries[index] = if (multi) entry.toggle(raw, true) else FormEntry(picked = listOf(raw))
                                    }
                                }
                                if (q.typed && !item.options.isNullOrEmpty()) {
                                    Surface(shape = RoundedCornerShape(12.dp), color = questionCardColor(),
                                        border = BorderStroke(if (entry.other) 2.dp else 1.dp, if (entry.other) ink else questionHairline())) {
                                        Row(Modifier.fillMaxWidth().testTag("bot-question-other").clickable { entries[index] = entry.toggleOther() }
                                            .heightIn(min = 52.dp).padding(horizontal = 15.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Icon(Icons.Default.Edit, null, Modifier.size(18.dp), tint = muted)
                                            Text(stringResource(R.string.chats_question_other), Modifier.padding(start = 12.dp))
                                        }
                                    }
                                }
                                if (entry.other && q.typed && !dismiss) {
                                    val aboveKeyboard = rememberAboveKeyboard()
                                    AnswerField(entry.words, { entries[index] = entries[index].copy(words = it) },
                                        stringResource(R.string.chats_question_your_answer),
                                        aboveKeyboard.field.then(aboveKeyboard.buttons), onKey = ::forward, voice = voice)
                                }
                            }
                        }
                        if (index == 0) {
                            q.ownBody?.let { body ->
                                if (req.category == "approval") QuestionBodyFull(body, onLink ?: {})
                                else if (body.trim() != context || body.contains("](")) {
                                    Disclosure(stringResource(R.string.decision_background)) { QuestionBodyFull(body, onLink ?: {}) }
                                }
                            }
                            if (!req.files.isNullOrEmpty()) Disclosure(stringResource(R.string.decision_attachments)) { QuestionFiles(q) }
                        }
                    }
                    if (failure != null) Text(failure, Modifier.testTag("bot-question-failure"), color = MaterialTheme.colorScheme.error)
                }
            }

            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (onSkip != null) NuphosFilledButton(onClick = onSkip, modifier = Modifier.widthIn(min = 94.dp).heightIn(min = 50.dp).testTag("inbox-skip"),
                    shape = RoundedCornerShape(11.dp), border = BorderStroke(1.dp, questionHairline()),
                    colors = ButtonDefaults.outlinedButtonColors(containerColor = questionCardColor(), contentColor = ink)) {
                    Text(stringResource(R.string.decision_skip), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                }
                when {
                    isSecret || q.signsInOnDesktop -> Unit
                    isConnect -> Primary(stringResource(R.string.chats_question_choose_credentials), Modifier.weight(1f).testTag("bot-question-connect"), click = onConnect)
                    computer != null && !entry.other -> Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        req.options.orEmpty().filterNot { it == skipReply }.forEach { option ->
                            Primary(option, Modifier.fillMaxWidth()) { onAnswer(option) }
                        }
                    }
                    else -> {
                        val sends = review || items.size == 1
                        val action = when {
                            review -> pluralStringResource(R.plurals.decision_send_answers, items.size, items.size)
                            sends -> stringResource(R.string.send)
                            editing -> stringResource(R.string.decision_review)
                            multi && entry.picked.isNotEmpty() -> pluralStringResource(R.plurals.decision_selected, entry.picked.size, entry.picked.size)
                            else -> stringResource(R.string.decision_next)
                        }
                        Primary(action, Modifier.weight(1f).heightIn(min = 50.dp).testTag("decision-forward"),
                            voice?.free != false && (if (sends) entries.all { it.answered } else entry.answered)) {
                            forward()
                        }
                    }
                }
            }
        }
    }
    if (later && onLater != null) AlertDialog(onDismissRequest = { later = false },
        title = { Text(stringResource(R.string.chats_question_snooze)) }, text = {
            Column {
                snoozeTimes().forEach { (preset, until) ->
                    NuphosTextButton({ later = false; onLater(until) }) {
                        Text(stringResource(when (preset) {
                            SnoozePreset.Hour -> R.string.chats_question_snooze_hour
                            SnoozePreset.Tomorrow -> R.string.chats_question_snooze_tomorrow
                            SnoozePreset.NextMonday -> R.string.chats_question_snooze_monday
                        }))
                    }
                }
            }
        }, confirmButton = { NuphosTextButton({ later = false }) { Text(stringResource(R.string.cancel)) } })
    if (dismiss && onDismiss != null) AlertDialog(onDismissRequest = { dismiss = false },
        title = { Text(stringResource(R.string.chats_question_dismiss)) },
        text = { OutlinedTextField(reason, { reason = it.take(DISMISS_REASON_LIMIT) },
            Modifier.testTag("bot-question-dismiss-reason"), singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { submitReason() }),
            placeholder = { Text(stringResource(R.string.chats_question_dismiss_reason)) }) },
        confirmButton = { NuphosTextButton({ submitReason() }, Modifier.testTag("bot-question-dismiss-send")) { Text(stringResource(R.string.chats_question_dismiss)) } },
        dismissButton = { NuphosTextButton({ dismiss = false }) { Text(stringResource(R.string.cancel)) } })
}

@Composable
private fun Disclosure(label: String, body: @Composable () -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), fontSize = 15.sp, fontWeight = FontWeight.Medium)
        Icon(if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null, tint = LocalMuted.current)
    }
    if (expanded) body()
}
