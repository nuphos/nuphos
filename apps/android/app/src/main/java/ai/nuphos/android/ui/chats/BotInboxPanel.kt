package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosTapIcon
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.chat.BotTaskRow
import ai.nuphos.android.ui.chat.SectionTitle
import ai.nuphos.android.ui.chat.SummaryCard
import ai.nuphos.android.ui.chat.SummaryNote
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosMotion
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** What a Bot's capsule counts: its open questions and the Tasks still running. */
internal data class BotInboxCount(val questions: Int, val running: Int) {
    val total get() = questions + running
    val label get() = if (total > 99) "99+" else total.toString()

    companion object {
        val None = BotInboxCount(0, 0)

        /** A Task that waits is counted by its question, and an idle one not at all. */
        fun of(questions: Int, tasks: List<AgentStore.TaskState>) = BotInboxCount(questions, tasks.count { it == AgentStore.TaskState.Running })
    }
}

/** The panel's outline as it grows: the capsule's own at 0, the whole panel at 1. [pill] is in the panel's coordinates. */
internal fun inboxOutline(pill: Rect, panel: Size, grown: Float, corner: Float) =
    RoundRect(lerp(pill, panel.toRect(), grown), CornerRadius(lerp(pill.height / 2, corner, grown)))

/** How far a part has come within its share, [from] to [to], of the panel's growth. */
internal fun share(grown: Float, from: Float, to: Float) = ((grown - from) / (to - from)).coerceIn(0f, 1f)

/**
 * A Bot's inbox, floating over its chat: one open question at a time, answered in its card, then the Tasks the Bot dispatched.
 * It grows out of the capsule ([pill], in root coordinates) and shrinks back into it on Back, a swipe up or a tap outside.
 * [answers] outlives the panel, so an answer sent as it closes still arrives.
 */
@Composable
internal fun BotInboxPanel(session: ChannelSession, tasks: List<AgentConversation>, pill: Rect, answers: CoroutineScope, allowed: () -> Boolean,
                           onLink: (String) -> Unit, onOpenTask: (String) -> Unit, onDismiss: () -> Unit) {
    val grown = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val connect = rememberQuestionConnect(session.open, allowed)
    val focus = LocalFocusManager.current
    LaunchedEffect(Unit) {
        // The composer under the panel gives up the keyboard.
        focus.clearFocus()
        grown.animateTo(1f, NuphosMotion.settle(NuphosMotion.GROW))
    }
    // The panel is back in the capsule before the chat changes under it.
    fun close(then: () -> Unit = {}) {
        scope.launch {
            grown.animateTo(0f, NuphosMotion.settle(NuphosMotion.GROW))
            onDismiss()
            then()
        }
    }
    fun reopen() = scope.launch { grown.animateTo(1f, NuphosMotion.settle(NuphosMotion.CONTENT)) }
    PredictiveBackHandler { back ->
        try {
            back.collect { grown.snapTo(1f - it.progress / 4) }
            close()
        } catch (cancelled: CancellationException) {
            reopen()
            throw cancelled
        }
    }
    val density = LocalDensity.current
    val background = MaterialTheme.colorScheme.background
    val hairline = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)
    val scrim = MaterialTheme.colorScheme.scrim.copy(alpha = 0.32f)
    // A flick up of this speed closes the panel wherever it is.
    val flick = with(density) { 125.dp.toPx() }
    var base by remember { mutableStateOf(Offset.Zero) }
    var origin by remember { mutableStateOf(Offset.Zero) }
    var height by remember { mutableIntStateOf(1) }
    val drag = rememberDraggableState { delta -> scope.launch { grown.snapTo((grown.value + delta / height).coerceIn(0f, 1f)) } }
    val title = stringResource(R.string.shell_page_inbox)
    Box(Modifier.fillMaxSize().onGloballyPositioned { base = it.positionInRoot() }) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = share(grown.value, 0f, 0.6f) }.background(scrim)
            .pointerInput(Unit) { detectTapGestures { close() } })
        Column(
            Modifier.align(Alignment.TopCenter).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                .padding(top = with(density) { (pill.top - base.y).coerceAtLeast(0f).toDp() }, start = 12.dp, end = 12.dp, bottom = 12.dp)
                .widthIn(max = 520.dp).fillMaxWidth()
                .onGloballyPositioned { origin = it.positionInRoot(); height = it.size.height.coerceAtLeast(1) }
                .drawWithContent {
                    val outline = Path().apply { addRoundRect(inboxOutline(pill.translate(-origin), size, grown.value, 24.dp.toPx())) }
                    // The surface fades in over the capsule, so the capsule's name seems to fade into it.
                    val solid = share(grown.value, 0f, 0.3f)
                    clipPath(outline) {
                        drawRect(background, alpha = solid)
                        this@drawWithContent.drawContent()
                    }
                    drawPath(outline, hairline, alpha = solid, style = Stroke(1.dp.toPx()))
                }
                .draggable(drag, Orientation.Vertical, onDragStopped = { velocity ->
                    if (velocity < -flick || grown.value < 0.75f) close() else reopen()
                })
                .animateContentSize(NuphosMotion.settle(NuphosMotion.RESIZE))
                .semantics { paneTitle = title }.testTag("bot-inbox"),
        ) {
            val questions = session.questions
            // Answering the question in view brings the next one into its place.
            var index by rememberSaveable { mutableIntStateOf(0) }
            // Each question keeps its typed answer or form while another is in view.
            val drafts = rememberSaveableStateHolder()
            val at = index.coerceIn(0, questions.lastIndex.coerceAtLeast(0))
            // Content arrives once the panel has started to grow, and leaves smaller, towards the capsule.
            Column(Modifier.graphicsLayer {
                val shown = share(grown.value, 0.2f, 0.9f)
                val scale = lerp(if (grown.targetValue == 0f) 0.7f else 0.9f, 1f, shown)
                val blur = 5.dp.toPx() * (1f - shown)
                alpha = shown
                scaleX = scale
                scaleY = scale
                transformOrigin = TransformOrigin(0.5f, 0f)
                renderEffect = if (blur > 0f) BlurEffect(blur, blur) else null
            }) {
                Row(Modifier.fillMaxWidth().height(44.dp).padding(start = 16.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(if (questions.isEmpty()) R.string.shell_page_inbox else R.string.chat_summary_needs_input),
                            Modifier.weight(1f, fill = false).semantics { heading() }, style = IosText.headline, maxLines = 1,
                            overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurface)
                        if (questions.size > 1) Text("${at + 1}/${questions.size}", Modifier.padding(start = 8.dp).testTag("bot-inbox-position"),
                            style = IosText.subheadline, color = LocalMuted.current)
                    }
                    if (questions.size > 1) {
                        PanelButton(Icons.Outlined.KeyboardArrowUp, R.string.chat_image_previous, "bot-inbox-previous", at > 0) { index = at - 1 }
                        PanelButton(Icons.Outlined.KeyboardArrowDown, R.string.chat_image_next, "bot-inbox-next", at < questions.lastIndex) { index = at + 1 }
                    }
                    PanelButton(Icons.Outlined.Close, R.string.shell_close, "bot-inbox-close") { close() }
                }
                val scroll = rememberScrollState()
                // Content that fits leaves its drags to the panel, so a swipe up anywhere closes it.
                Column(Modifier.weight(1f, fill = false).verticalScroll(scroll, enabled = scroll.canScrollForward || scroll.canScrollBackward)
                    .padding(start = 12.dp, end = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    AnimatedContent(questions.getOrNull(at), contentKey = { it?.id }, label = "bot-inbox-question", transitionSpec = {
                        val arrive = fadeIn(NuphosMotion.settle(NuphosMotion.CONTENT)) + scaleIn(NuphosMotion.settle(NuphosMotion.CONTENT), initialScale = 0.9f)
                        arrive togetherWith fadeOut(NuphosMotion.settle(NuphosMotion.CONTENT)) using null
                    }) { question ->
                        if (question == null) Box(Modifier.padding(horizontal = 4.dp, vertical = 6.dp)) { SummaryNote(stringResource(R.string.chat_summary_no_questions)) }
                        // The card shares the panel with the Tasks and the keyboard: the dense text and pills, on a 40dp touch target.
                        else CompositionLocalProvider(LocalDenseQuestions provides true, LocalMinimumInteractiveComponentSize provides 40.dp) {
                            ClearOfKeyboard { drafts.SaveableStateProvider(question.id) {
                                BotQuestionCard(question, onOpen = { close { onLink(question.link(session.teamId)) } },
                                    onAnswer = { option -> if (allowed()) session.answer(question, option, answers) },
                                    onForm = { body -> if (allowed()) session.answer(question, body, answers) },
                                    showsFrom = question.sessionId != session.questionsBotId, onLink = onLink,
                                    failure = session.answerFailure(question), onConnect = { connect(question) }, answersInPlace = true, lettered = true,
                                    onDismiss = { if (allowed()) session.dismiss(question, answers) })
                            } }
                        }
                    }
                    if (tasks.isNotEmpty()) SummaryCard {
                        SectionTitle(R.string.chat_summary_children)
                        tasks.forEach { task -> BotTaskRow(task) { if (allowed()) close { onOpenTask(task.sessionId) } } }
                    }
                }
            }
        }
    }
}

/**
 * A question whose answer is being typed: its last 76dp, the field with the card's edge and a gap under it, scroll clear
 * of the keyboard, where the field's own request stops flush with the panel's edge.
 */
@Composable
private fun ClearOfKeyboard(content: @Composable () -> Unit) {
    val requester = remember { BringIntoViewRequester() }
    var typing by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    val tail = with(LocalDensity.current) { 76.dp.toPx() }
    LaunchedEffect(typing, keyboard, size) {
        if (typing && keyboard > 0) requester.bringIntoView(Rect(0f, size.height - tail, size.width.toFloat(), size.height.toFloat()))
    }
    Box(Modifier.onSizeChanged { size = it }.onFocusChanged { typing = it.hasFocus }.bringIntoViewRequester(requester)) { content() }
}

@Composable
private fun PanelButton(icon: ImageVector, label: Int, tag: String, enabled: Boolean = true, onClick: () -> Unit) =
    NuphosTapIcon(onClick, Modifier.size(40.dp).testTag(tag), enabled = enabled) { Icon(icon, stringResource(label), Modifier.size(20.dp)) }
