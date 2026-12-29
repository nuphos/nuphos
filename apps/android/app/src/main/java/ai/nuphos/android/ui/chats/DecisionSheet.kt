package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.AskedSecretCard
import ai.nuphos.android.ui.components.*
import ai.nuphos.android.ui.theme.*
import androidx.compose.foundation.*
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
    request.desktop != null -> "Your turn on a computer"
    secretPart != null -> "Secret needed"
    connectable || signsInOnDesktop -> "Connection needed"
    else -> null
}

@Composable
private fun Primary(text: String, modifier: Modifier, enabled: Boolean = true, click: () -> Unit) {
    Button(onClick = click, enabled = enabled, modifier = modifier.heightIn(min = 48.dp),
        shape = RoundedCornerShape(11.dp), contentPadding = PaddingValues(12.dp, 10.dp),
        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.onSurface,
            contentColor = MaterialTheme.colorScheme.surface)) {
        Text(text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
internal fun CompactDecision(
    q: BotQuestion, showSource: Boolean, onOpen: () -> Unit, onAnswer: () -> Unit, failure: String?,
) {
    val count = q.form?.size ?: 1
    val status = if (q.request.snoozed(Instant.now())) "Snoozed" else q.kindLabel()
        ?: if (count == 1) "1 question pending" else "$count questions pending"
    Surface(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("bot-question"),
        shape = NuphosRadius.card, color = questionCardColor(), shadowElevation = 1.dp,
        border = BorderStroke(1.dp, questionHairline())) {
        Column(Modifier.padding(16.dp)) {
            if (showSource) QuestionSourceRow(q, onOpen)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Box(Modifier.size(8.dp).background(LocalAttention.current, androidx.compose.foundation.shape.CircleShape))
                Text(status, color = LocalAttention.current, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
            }
            Text(q.request.question.substringBefore("? ").let { if (it == q.request.question) it else "$it?" },
                Modifier.padding(top = 7.dp).testTag("bot-question-heading"), fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
            q.summary?.let { Text(it, color = MaterialTheme.colorScheme.secondary, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            if (!q.request.files.isNullOrEmpty()) Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.AttachFile, null, Modifier.size(16.dp), tint = LocalMuted.current)
                Text("Attachments", color = LocalMuted.current, fontSize = 13.sp)
            }
            if (failure != null) Text(failure, color = MaterialTheme.colorScheme.error)
            Primary("Answer", Modifier.padding(top = 14.dp).fillMaxWidth().testTag("bot-question-answer"), click = onAnswer)
        }
    }
}

@Composable
private fun Choice(label: String, checked: Boolean, multi: Boolean, click: () -> Unit) {
    val ink = MaterialTheme.colorScheme.onSurface
    Surface(shape = RoundedCornerShape(12.dp), color = questionCardColor(),
        border = BorderStroke(if (checked) 2.dp else 1.dp, if (checked) ink else questionHairline())) {
        Row(Modifier.fillMaxWidth().clickable(role = if (multi) Role.Checkbox else Role.RadioButton, onClick = click)
            .semantics { selected = checked }.heightIn(min = 54.dp).padding(horizontal = 14.dp, vertical = 10.dp),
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
    failure: String? = null, askReason: Boolean = false,
) {
    val req = q.request
    val items = q.form ?: listOf(DecisionQuestion(req.question, req.options))
    val entries = rememberSaveable(q.id, items, saver = formSaver) { items.map { FormEntry.start(it) }.toMutableStateList() }
    var step by rememberSaveable(q.id, items) { mutableIntStateOf(0) }
    var editing by rememberSaveable(q.id, items) { mutableStateOf(false) }
    val review = step == items.size
    val index = step.coerceAtMost(items.lastIndex)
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
    var reason by remember { mutableStateOf("") }
    val title = when {
        computer != null -> "Computer"
        isSecret -> "Secret"
        isConnect -> "Connect account"
        review -> "Review"
        items.size > 1 -> "${index+1} of ${items.size}"
        else -> "Question"
    }
    val ink = MaterialTheme.colorScheme.onSurface
    val muted = LocalMuted.current
    val heading = item.question.substringBefore("? ").let { if (it == item.question) it else "$it?" }
    val context = item.question.substringAfter("? ", "").ifBlank { if (items.size == 1) q.summary.orEmpty() else "" }
    Box {
        Column(Modifier.fillMaxWidth().imePadding().testTag("decision-sheet")) {
            NuphosSheetHeader(title, onClose = onClose, closeContentDescription = "Close question", actions = {
                Box {
                    NuphosIconButton(onClick = { menu = true }, contentDescription = "More actions") {
                        Icon(Icons.Default.MoreHoriz, null, tint = it)
                    }
                    NuphosMenu(menu, { menu = false }) {
                        if (skipReply != null) NuphosMenuItem("Skip sign-in and reply to Bot", { menu = false; onAnswer(skipReply) })
                        if (onLater != null) {
                            if (req.snoozed(Instant.now())) NuphosMenuItem("Unsnooze", { menu = false; onLater(null) })
                            else NuphosMenuItem(stringResource(R.string.chats_question_snooze), { menu = false; later = true })
                        }
                        if (onDismiss != null) NuphosMenuItem(stringResource(R.string.chats_question_dismiss), {
                            menu = false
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
                    Text(if (review) "Send these answers?" else heading,
                        Modifier.fillMaxWidth().semantics { heading() }, fontSize = 20.sp, lineHeight = 25.sp,
                        fontWeight = FontWeight.Bold, color = ink)
                    if (!review && (multi || context.isNotEmpty())) Text(listOfNotNull(if (multi) "Choose any." else null,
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
                            isSecret -> AskedSecretCard(q, requireNotNull(q.secretPart))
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
                                        Row(Modifier.fillMaxWidth().clickable { entries[index] = entry.toggleOther() }
                                            .heightIn(min = 52.dp).padding(horizontal = 15.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Icon(Icons.Default.Edit, null, Modifier.size(18.dp), tint = muted)
                                            Text(stringResource(R.string.chats_question_other), Modifier.padding(start = 12.dp))
                                        }
                                    }
                                }
                                if (entry.other && q.typed) OutlinedTextField(entry.words, { entries[index] = entry.copy(words = it) },
                                    Modifier.fillMaxWidth(), placeholder = { Text(stringResource(R.string.chats_question_your_answer)) })
                            }
                        }
                        if (index == 0) {
                            q.ownBody?.takeUnless { it.trim() == context }?.let { body ->
                                Disclosure("Background") { QuestionBodyFull(body, onLink ?: {}) }
                            }
                            if (!req.files.isNullOrEmpty()) Disclosure("Attachments") { QuestionFiles(q) }
                        }
                    }
                    if (failure != null) Text(failure, color = MaterialTheme.colorScheme.error)
                }
            }

            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (onSkip != null) OutlinedButton(onClick = onSkip, modifier = Modifier.widthIn(min = 94.dp).heightIn(min = 50.dp).testTag("inbox-skip"),
                    shape = RoundedCornerShape(11.dp), border = BorderStroke(1.dp, questionHairline()),
                    colors = ButtonDefaults.outlinedButtonColors(containerColor = questionCardColor(), contentColor = ink)) {
                    Text("Skip", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                }
                when {
                    isSecret || q.signsInOnDesktop -> Unit
                    isConnect -> Primary(stringResource(R.string.chats_question_choose_credentials), Modifier.weight(1f), click = onConnect)
                    computer != null && !entry.other -> req.options.orEmpty().filterNot { it == skipReply }.forEach { option ->
                        Primary(option, Modifier.weight(1f)) { onAnswer(option) }
                    }
                    else -> {
                        val sends = review || items.size == 1
                        val action = when {
                            review -> "Send ${items.size} answers"
                            sends -> stringResource(R.string.send)
                            editing -> "Review"
                            multi && entry.picked.isNotEmpty() -> "Next · ${entry.picked.size} selected"
                            else -> "Next"
                        }
                        Primary(action, Modifier.weight(1f).heightIn(min = 50.dp).testTag("decision-forward"),
                            if (sends) entries.all { it.answered } else entry.answered) {
                            if (!sends) { step = if (editing) items.size else step + 1; editing = false }
                            else if (q.form != null) onForm(BotQuestion.formAnswer(entries.toList()))
                            else if (entry.other) onForm(entry.answer)
                            else onAnswer(entry.picked.single())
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
                    TextButton({ later = false; onLater(until) }) {
                        Text(stringResource(when (preset) {
                            SnoozePreset.Hour -> R.string.chats_question_snooze_hour
                            SnoozePreset.Tomorrow -> R.string.chats_question_snooze_tomorrow
                            SnoozePreset.NextMonday -> R.string.chats_question_snooze_monday
                        }))
                    }
                }
            }
        }, confirmButton = { TextButton({ later = false }) { Text(stringResource(R.string.cancel)) } })
    if (dismiss && onDismiss != null) AlertDialog(onDismissRequest = { dismiss = false },
        title = { Text(stringResource(R.string.chats_question_dismiss)) },
        text = { OutlinedTextField(reason, { reason = it.take(DISMISS_REASON_LIMIT) }, placeholder = { Text(stringResource(R.string.chats_question_dismiss_reason)) }) },
        confirmButton = { TextButton({ dismiss = false; onDismiss(reason.trim().ifEmpty { null }) }) { Text(stringResource(R.string.chats_question_dismiss)) } },
        dismissButton = { TextButton({ dismiss = false }) { Text(stringResource(R.string.cancel)) } })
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
