package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.R
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.ResolvedEntity
import ai.nuphos.android.session.BotQuestions
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.RuntimeMark
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosRadius
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope

// The Nuphos objects a post names (#6602), as iOS draws them: card rows under the post, chips
// in its text, and the marks both wear.

@Composable
private fun ResolvedEntity.Tone.color(): Color = when (this) {
    ResolvedEntity.Tone.Quiet -> LocalMuted.current
    ResolvedEntity.Tone.Attention -> IosColor.attention
    ResolvedEntity.Tone.Success -> IosColor.success
    ResolvedEntity.Tone.Warning -> MaterialTheme.colorScheme.tertiary
}

/** iOS `Theme.heading` for what is still to do, `Theme.body` once done, muted once withdrawn. */
@Composable
private fun titleColor(entity: ResolvedEntity, line: ResolvedEntity.Line) = when {
    line.struck -> LocalMuted.current
    entity.done -> MaterialTheme.colorScheme.onSurfaceVariant
    else -> MaterialTheme.colorScheme.onSurface
}

/** A dashed ring: what the viewer cannot see. */
private fun Modifier.dashed(color: Color, corner: Dp, on: Float, off: Float) = drawBehind {
    val stroke = 1.dp.toPx()
    drawRoundRect(
        color, Offset(stroke / 2, stroke / 2), Size(size.width - stroke, size.height - stroke), CornerRadius(corner.toPx()),
        Stroke(stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(on.dp.toPx(), off.dp.toPx()))),
    )
}

/** A hairline along the top, inset past a card row's leading lane. */
@Composable
private fun Modifier.divided(divided: Boolean): Modifier {
    if (!divided) return this
    val color = IosColor.separator
    return drawBehind { drawLine(color, Offset(52.dp.toPx(), 0f), Offset(size.width, 0f), 1.dp.toPx()) }
}

@Composable
private fun Lucide(id: Int, size: Dp, tint: Color, modifier: Modifier = Modifier) =
    Icon(painterResource(id), null, modifier.size(size), tint = tint)

/** The object's own mark: a to-do's ring or check, a clock, an Inbox tray, a face. */
@Composable
private fun EntityGlyph(entity: ResolvedEntity, size: Dp) {
    when (entity.ref.kind) {
        EntityRef.Kind.todo -> if (entity.done) {
            Box(Modifier.size(size).background(IosColor.success, CircleShape), contentAlignment = Alignment.Center) {
                Lucide(R.drawable.team_lucide_check, size * 0.62f, Color.White)
            }
        } else Lucide(R.drawable.entity_lucide_circle, size, entity.line().tone.color())
        EntityRef.Kind.trigger -> if (entity.status == "paused") Lucide(R.drawable.entity_lucide_pause, size, MaterialTheme.colorScheme.tertiary)
            else Lucide(R.drawable.ic_task_summary_clock, size, MaterialTheme.colorScheme.onSurfaceVariant)
        EntityRef.Kind.decision -> Lucide(R.drawable.home_tab_inbox, size, entity.line().tone.color())
        EntityRef.Kind.thread -> if (entity.bot) AgentAvatar(entity.ref.id, entity.agentRuntime, size, showBadge = false)
            else RuntimeMark(entity.agentRuntime, size)
    }
}

/** A card row's leading lane: the to-do's ring and a Bot's face bare, anything else on a tile. */
@Composable
private fun EntityLead(entity: ResolvedEntity) {
    val kind = entity.ref.kind
    if (kind == EntityRef.Kind.todo || (kind == EntityRef.Kind.thread && entity.bot)) {
        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { EntityGlyph(entity, if (kind == EntityRef.Kind.todo) 19.dp else 28.dp) }
    } else {
        // Tinted for what waits on someone: an Inbox card still open, a paused schedule.
        val tint = when (entity.status) {
            "pending" -> IosColor.attention.copy(alpha = 0.1f)
            "paused" -> MaterialTheme.colorScheme.tertiary.copy(alpha = 0.1f)
            else -> MaterialTheme.colorScheme.primaryContainer
        }
        Box(Modifier.size(28.dp).background(tint, RoundedCornerShape(8.dp)), contentAlignment = Alignment.Center) { EntityGlyph(entity, 15.dp) }
    }
}

/** A running object's dot, with its halo; one waiting on the viewer, without. The halo takes no room. */
@Composable
private fun EntityDot(tone: ResolvedEntity.Tone) {
    val color = tone.color()
    Box(Modifier.size(6.dp).drawBehind {
        if (tone == ResolvedEntity.Tone.Success) drawCircle(color.copy(alpha = 0.2f), 6.dp.toPx())
        drawCircle(color)
    })
}

/** The mark before a state's words in the meta line. */
@Composable
private fun EntityStateMark(entity: ResolvedEntity, tone: ResolvedEntity.Tone) {
    if (entity.ref.kind == EntityRef.Kind.thread && (entity.status == "running" || entity.status == "waiting")) {
        EntityDot(tone)
        return
    }
    val icon = if (tone == ResolvedEntity.Tone.Success) R.drawable.team_lucide_check else when (entity.status) {
        "snoozed" -> R.drawable.entity_lucide_moon
        "withdrawn" -> R.drawable.entity_lucide_undo_2
        "archived" -> R.drawable.task_archived
        else -> return
    }
    Lucide(icon, 11.dp, tone.color())
}

/** One object as a card row; unavailable, a muted row with nothing to open. Without [onOpen], it only shows. */
@Composable
internal fun EntityRow(entity: ResolvedEntity?, onOpen: ((ResolvedEntity) -> Unit)? = null, divided: Boolean = false) {
    Box(Modifier.fillMaxWidth().height(48.dp).divided(divided)) {
        when {
            // Nil while it is read.
            entity == null -> Unit
            !entity.accessible -> UnavailableRow()
            else -> {
                val open = onOpen?.takeIf { entity.opens }
                val line = entity.line()
                val muted = LocalMuted.current
                Row(
                    Modifier.fillMaxSize()
                        .then(if (open != null) Modifier.clickable { open(entity) } else Modifier.semantics(mergeDescendants = true) {})
                        .testTag("entity.${entity.ref.kind.name}.${entity.ref.id}")
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    EntityLead(entity)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(entity.title, style = IosText.subheadline, color = titleColor(entity, line), maxLines = 1, overflow = TextOverflow.Ellipsis,
                            textDecoration = if (line.struck) TextDecoration.LineThrough else null)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(line.kind, style = IosText.caption, color = muted, maxLines = 1)
                            line.state?.let { state ->
                                Text("·", Modifier.clearAndSetSemantics {}, style = IosText.caption, color = muted)
                                EntityStateMark(entity, line.tone)
                                Text(state, style = IosText.caption, color = line.tone.color(), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                    if (open != null) Lucide(R.drawable.chat_lucide_chevron_right, 14.dp, muted)
                }
            }
        }
    }
}

@Composable
private fun UnavailableRow() {
    val muted = LocalMuted.current
    Row(
        Modifier.fillMaxSize().semantics(mergeDescendants = true) {}.padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(28.dp).dashed(IosColor.outline, 8.dp, 3f, 2f), contentAlignment = Alignment.Center) {
            Lucide(R.drawable.entity_lucide_unlink, 14.dp, muted)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(stringResource(R.string.entity_unavailable_title), style = IosText.subheadline, color = muted, maxLines = 1)
            Text(stringResource(R.string.entity_unavailable_detail), style = IosText.caption, color = muted, maxLines = 1)
        }
    }
}

/**
 * The objects a post carries, under it: one card, one grouped card for two or three, and past
 * three the first three and a row opening all of them.
 */
@Composable
internal fun EntityTray(refs: List<EntityRef>, entities: Map<EntityRef, ResolvedEntity>, onOpen: (ResolvedEntity) -> Unit) {
    var all by remember { mutableStateOf(false) }
    val more = refs.size - 3
    val shape = NuphosRadius.card
    // One the viewer cannot see stands alone as a dashed outline.
    val lone = refs.size == 1 && entities[refs[0]]?.accessible == false
    Column(
        Modifier.widthIn(max = 380.dp).fillMaxWidth()
            .then(if (lone) Modifier.dashed(IosColor.outline, NuphosRadius.cardCorner, 4f, 3f)
                else Modifier.clip(shape).background(IosColor.raised).border(1.dp, IosColor.separator, shape)),
    ) {
        (if (more > 0) refs.take(3) else refs).forEachIndexed { index, ref -> EntityRow(entities[ref], onOpen, divided = index > 0) }
        if (more > 0) Text(
            stringResource(R.string.entity_more, more),
            Modifier.fillMaxWidth().height(40.dp).divided(true).clickable { all = true }.testTag("entity.more")
                .padding(start = 52.dp).wrapContentHeight(Alignment.CenterVertically),
            style = IosText.footnote, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (all) EntitySheetFrame(stringResource(R.string.entity_items), onDismiss = { all = false }) {
        refs.forEachIndexed { index, ref ->
            EntityRow(entities[ref], { entity -> all = false; onOpen(entity) }, divided = index > 0)
        }
    }
}

/** A chip's height, iOS `EntityChip.height`, and how wide one grows before its title is cut. */
private val CHIP_HEIGHT = 26.dp
private val CHIP_MAX = 220.dp

/**
 * The chips for the objects [text] links to mid-sentence, keyed by link, for [ai.nuphos.android.ui.components.MarkdownText]
 * to set in the line. A chip is as wide as its words, so a wrapped one starts flush with the line.
 */
@Composable
internal fun rememberEntityChips(text: String, entities: Map<EntityRef, ResolvedEntity>, onLink: (String) -> Unit): Map<String, InlineTextContent> {
    val links = remember(text) { EntityRef.links(text) }
    if (links.isEmpty()) return emptyMap()
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val unavailable = stringResource(R.string.entity_unavailable)
    val open by rememberUpdatedState(onLink)
    // Rebuilt only when what a chip shows changes, not on every poll.
    return remember(links, entities, density, unavailable) { links.entries.associate { (ref, words) ->
        val entity = entities[ref]
        val shown = when {
            entity == null -> words
            !entity.accessible -> unavailable
            else -> entity.title
        }
        val textWidth = with(density) { measurer.measure(shown, IosText.footnote, maxLines = 1).size.width.toDp() }
        // 7 on each side and the ring; a mark and its gap before the words; a dot or check and its gap after.
        val lead = if (entity == null) 0.dp else if (entity.accessible) 17.dp else 16.dp
        val trail = when {
            entity == null || !entity.accessible -> 0.dp
            chipDot(entity) -> 10.dp
            chipCheck(entity) -> 16.dp
            else -> 0.dp
        }
        val width = minOf(textWidth + lead + trail + 16.dp, CHIP_MAX)
        ref.url to InlineTextContent(
            with(density) { Placeholder(width.toSp(), CHIP_HEIGHT.toSp(), PlaceholderVerticalAlign.Center) },
        ) { EntityChip(entity, words, onLink = { open(ref.url) }) }
    } }
}

private fun chipDot(entity: ResolvedEntity): Boolean {
    val tone = entity.line().tone
    return tone == ResolvedEntity.Tone.Attention || (tone == ResolvedEntity.Tone.Success && entity.ref.kind == EntityRef.Kind.thread)
}

private fun chipCheck(entity: ResolvedEntity) = entity.ref.kind == EntityRef.Kind.decision && entity.line().tone == ResolvedEntity.Tone.Success

/** An object named mid-sentence: a chip that lifts off the bubble. */
@Composable
private fun EntityChip(entity: ResolvedEntity?, words: String, onLink: () -> Unit) {
    val shape = RoundedCornerShape(7.dp)
    val muted = LocalMuted.current
    if (entity != null && !entity.accessible) {
        Row(
            Modifier.fillMaxSize().dashed(IosColor.outline, 7.dp, 3f, 2f).padding(horizontal = 7.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Lucide(R.drawable.entity_lucide_unlink, 12.dp, muted)
            Text(stringResource(R.string.entity_unavailable), style = IosText.footnote, color = muted, maxLines = 1)
        }
        return
    }
    Row(
        Modifier.fillMaxSize().clip(shape).background(IosColor.raised).border(1.dp, IosColor.separator, shape)
            .then(if (entity?.opens == true) Modifier.clickable(onClick = onLink) else Modifier)
            .testTag("entity.chip.${entity?.ref?.id}")
            .padding(horizontal = 7.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (entity == null) {
            Text(words, style = IosText.footnote, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            return@Row
        }
        val line = entity.line()
        EntityGlyph(entity, 13.dp)
        Text(entity.title, Modifier.weight(1f, fill = false), style = IosText.footnote, color = titleColor(entity, line), maxLines = 1,
            overflow = TextOverflow.Ellipsis, textDecoration = if (line.struck) TextDecoration.LineThrough else null)
        if (chipDot(entity)) EntityDot(line.tone)
        else if (chipCheck(entity)) Lucide(R.drawable.team_lucide_check, 12.dp, IosColor.success)
    }
}

/** A sheet over the chat, so the chat stays where it was: its title, Done, and what it shows on a card. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EntitySheetFrame(title: String, onDismiss: () -> Unit, footer: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background,
        dragHandle = null,
    ) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = {

            NuphosSheetHeader(title, actions = {
                NuphosSheetTextAction(stringResource(R.string.done), ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), Modifier.testTag("entity.sheet.done"), emphasized = true)
            })
}) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(start = 16.dp, end = 16.dp, bottom = 16.dp)) {
            Column(content = content)
            footer?.invoke()
        }
}
    }
}

/**
 * A to-do or Inbox card opened over the chat or an Inbox question. An Inbox card still open is
 * answered here, through [inbox] when the Inbox opened it; any other shows as it is now.
 */
@Composable
internal fun EntitySheet(entity: ResolvedEntity, token: String, teamId: String, onOpenTask: (String) -> Unit, onLink: (String) -> Unit, inbox: Pair<OpenQuestions, CoroutineScope>? = null, onDismiss: () -> Unit) {
    val questions = inbox?.first ?: remember(token, teamId) { OpenQuestions(OpenQuestions.Api(token, teamId)) }
    // The Inbox's own scope outlives the sheet, so a refused answer still comes back with why.
    val scope = inbox?.second ?: rememberCoroutineScope()
    val inInbox = inbox != null
    val connect = rememberQuestionConnect(questions) { true }
    val session = entity.sessionId
    val question = questions.list.firstOrNull { it.sessionId == session && it.request.id == entity.ref.id }
    LaunchedEffect(entity) {
        if (entity.ref.kind != EntityRef.Kind.decision || entity.status != "pending" || session == null) return@LaunchedEffect
        // The Inbox's list keeps every question; a sheet's own reads only this Task's.
        if (inInbox) questions.refresh() else questions.refresh { rows -> BotQuestions.open(rows.filter { it.sessionId == session }) }
    }
    val title = stringResource(if (entity.ref.kind == EntityRef.Kind.todo) R.string.entity_todo else R.string.entity_inbox)
    EntitySheetFrame(title, onDismiss, footer = session?.let { id ->
        {
            NuphosButton(text = stringResource(R.string.entity_open_task), onClick = { onDismiss(); onOpenTask(id) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("entity.openTask"))
        }
    }) {
        if (question != null) {
            BotQuestionCard(
                question, showsFrom = false,
                onOpen = { onDismiss(); onOpenTask(question.sessionId) },
                onAnswer = { questions.answer(question, it, scope, inInbox); onDismiss() },
                onForm = { questions.answer(question, it, scope, inInbox); onDismiss() },
                failure = questions.failures[question.id],
                onConnect = { connect(question) },
                onDismiss = { reason -> questions.dismiss(question, reason, scope); onDismiss() },
                onLink = onLink,
            )
        } else {
            Box(Modifier.fillMaxWidth().clip(NuphosRadius.card).background(IosColor.raised).border(1.dp, IosColor.separator, NuphosRadius.card)) {
                EntityRow(entity)
            }
        }
    }
}
