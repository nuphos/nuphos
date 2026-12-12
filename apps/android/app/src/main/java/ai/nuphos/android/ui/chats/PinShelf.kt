package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosRadius
import ai.nuphos.android.ui.theme.RaisedDark
import ai.nuphos.android.ui.theme.RaisedLight
import android.graphics.Paint as AndroidPaint
import android.graphics.Path as AndroidPath
import android.graphics.RectF
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlin.math.roundToInt

/** Exact iOS `PinShelf.swift` & `AgentPage.swift` pinned-shelf geometry (points -> dp). */
internal object PinShelfMetrics {
    /** Room above a face for its bubble (`PinShelf.lane`). */
    const val LANE = 22f
    /** How far the bubble's tail reaches into the top of the face (`PinShelf.overlap`). */
    const val OVERLAP = 21f
    const val TILE_WIDTH = 76f
    const val TILE_SPACING = 16f
    const val PITCH = 92f
    const val TILE_BODY_HEIGHT = 100f
    const val AVATAR_SIZE = 64f
    const val AVATAR_LABEL_SPACING = 6f
    const val HORIZONTAL_PADDING = 16f
    const val VERTICAL_PADDING = 12f
    const val BUBBLE_EDGE = 6f
    const val BUBBLE_MAX_WIDTH = 168f
    const val BUBBLE_CORNER = 12f
    const val BUBBLE_TAIL_WIDTH = 12f
    const val BUBBLE_TAIL_HEIGHT = 6f
    const val BUBBLE_TAIL_TUCK = 0.5f
    const val BUBBLE_HORIZONTAL_PADDING = 8f
    const val BUBBLE_VERTICAL_PADDING = 4f
    const val BUBBLE_STROKE_WIDTH = 0.5f
}

/**
 * How far a bubble may reach past its tile on one side, matching iOS `PinShelf.reach(_:_:_:)`.
 * A neighbor with no bubble lends its whole pitch, shared half-and-half with a bubble beyond it;
 * otherwise the bubble keeps its `6dp` edge.
 */
internal fun pinBubbleReach(faces: List<Boolean>, index: Int, dir: Int): Float {
    val edge = PinShelfMetrics.BUBBLE_EDGE
    val next = index + dir
    if (next !in faces.indices || faces[next]) return edge
    val beyond = next + dir
    return if (beyond in faces.indices && faces[beyond]) PinShelfMetrics.PITCH / 2f + edge else PinShelfMetrics.PITCH
}

/**
 * Whether a pinned face shows a `PinBubble`, matching iOS `PinShelf.bubbled(_:)`.
 * Typing always shows the dots; otherwise an unread chat shows its newest post unless the
 * viewer sent it (`mine == true`). A question waits in the Inbox: it neither bubbles nor hides
 * an unread reply, so this reads the chat's own unread state rather than [PinStatus].
 */
internal fun shouldShowPinBubble(row: AgentConversation, typing: Boolean): Boolean {
    if (typing) return true
    if (!row.hasUnreadPosts()) return false
    val last = row.lastPost ?: return false
    return last.mine != true
}

/**
 * Android's Minikin line breaker does not break after ASCII `-`, `_`, or `/` with `Hyphens.None`,
 * splitting hyphenated Bot names like `release-planning` mid-word (`release-pl` / `anning`).
 * Adding a zero-width break opportunity (`\u200B`) after separators matches iOS CoreText's
 * natural wrap points without auto-hyphenating ordinary words.
 */
internal fun breakablePinLabel(title: String): String = buildString(title.length + 4) {
    title.forEachIndexed { i, ch ->
        append(ch)
        if ((ch == '-' || ch == '_' || ch == '/') &&
            i + 1 < title.length &&
            !title[i + 1].isWhitespace() &&
            title[i + 1] != '\u200B'
        ) {
            append('\u200B')
        }
    }
}

@Composable
internal fun pinActionLabel(row: AgentConversation, pinned: Boolean): String = stringResource(
    if (row.isBot || row.botId != null) {
        if (pinned) R.string.pins_unpin_bot else R.string.pins_pin_bot
    } else if (pinned) R.string.pins_unpin else R.string.pins_pin)

@Composable
internal fun PinAction(row: AgentConversation, pinned: Boolean, enabled: Boolean, onClick: () -> Unit) {
    DropdownMenuItem(text = { Text(pinActionLabel(row, pinned)) }, enabled = enabled,
        leadingIcon = { Icon(painterResource(if (pinned) R.drawable.bot_pin_off else R.drawable.bot_pin), null) },
        modifier = Modifier.testTag("pin-action:${row.sessionId}"), onClick = onClick)
}

/** Constrain both shelf and list previews to the list's horizontal inset. */
@Composable
internal fun BotPreviewMenu(expanded: Boolean, onDismissRequest: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    if (!expanded) return
    val inset = with(LocalDensity.current) { 16.dp.roundToPx() }
    val position = remember(inset) { object : PopupPositionProvider {
        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize,
            layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
            val x = (if (layoutDirection == LayoutDirection.Ltr) anchorBounds.left else anchorBounds.right - popupContentSize.width)
                .coerceIn(inset, (windowSize.width - popupContentSize.width - inset).coerceAtLeast(inset))
            val y = (if (anchorBounds.bottom + popupContentSize.height <= windowSize.height - inset)
                anchorBounds.bottom else anchorBounds.top - popupContentSize.height)
                .coerceIn(inset, (windowSize.height - popupContentSize.height - inset).coerceAtLeast(inset))
            return IntOffset(x, y)
        }
    } }
    Popup(popupPositionProvider = position, onDismissRequest = onDismissRequest,
        properties = PopupProperties(focusable = true)) {
        Surface(
            shape = NuphosRadius.card,
            color = MaterialTheme.colorScheme.background,
            border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)),
            tonalElevation = 0.dp,
            shadowElevation = 8.dp,
        ) {
            Column(Modifier.width(minOf(320.dp, (LocalConfiguration.current.screenWidthDp - 32).coerceAtLeast(1).dp))
                .verticalScroll(rememberScrollState()).padding(vertical = 8.dp), content = content)
        }
    }
}

/** A snapshot only: rendering a context preview never opens, polls or marks a chat read. */
@Composable
internal fun BotConversationPreview(row: AgentConversation) {
    val title = if (row.isChannel) row.displayTitleForChat else row.displayTitle
    val heading = MaterialTheme.colorScheme.onSurface
    val muted = LocalMuted.current
    Column(Modifier.fillMaxWidth().testTag("bot-conversation-preview")) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (row.isChannel) ChatIcon(row.faces.orEmpty(), title, 36.dp, row.groupPhoto)
            else AgentAvatar(row.sessionId, row.agentRuntime, 36.dp)
            Text(title, style = IosText.callout.copy(fontWeight = FontWeight.SemiBold), color = heading,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        val message = row.previewLine?.takeIf { it.isNotBlank() }
        Box(Modifier.padding(16.dp)) {
            Text(message ?: stringResource(R.string.pins_no_messages),
                if (message == null) Modifier.fillMaxWidth() else Modifier.fillMaxWidth()
                    .clip(RoundedCornerShape(20.dp))
                    .background(muted.copy(alpha = 0.10f)).padding(16.dp),
                style = IosText.callout, color = if (message == null) muted else heading,
                maxLines = 8, overflow = TextOverflow.Ellipsis)
        }
    }
}

private val PinBubbleTextStyle = TextStyle(fontSize = 12.sp, lineHeight = 15.sp, letterSpacing = 0.sp)

private data class PinBubbleSlot(
    val index: Int,
    val before: Float,
    val after: Float,
)

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun PinShelf(
    rows: List<AgentConversation>,
    status: (AgentConversation) -> PinStatus?,
    enabled: Boolean,
    onOpen: (AgentConversation) -> Unit,
    onUnpin: (AgentConversation) -> Unit,
    typing: (AgentConversation) -> Boolean,
) {
    val tileStatuses = rows.map(status)
    val tileTyping = rows.map(typing)
    val faces = rows.indices.map { i -> shouldShowPinBubble(rows[i], tileTyping[i]) }
    val bubbleSlots = rows.indices.mapNotNull { i ->
        if (!faces[i]) null
        else PinBubbleSlot(
            index = i,
            before = pinBubbleReach(faces, i, -1),
            after = pinBubbleReach(faces, i, 1),
        )
    }
    val tilesWidth = (rows.size * PinShelfMetrics.TILE_WIDTH +
        (rows.size - 1).coerceAtLeast(0) * PinShelfMetrics.TILE_SPACING).dp
    val heading = MaterialTheme.colorScheme.onSurface

    BoxWithConstraints(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .testTag("pinned-bots-shelf"),
    ) {
        val viewportWidth = maxWidth
        Box(
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            Box(
                Modifier
                    .widthIn(min = viewportWidth)
                    .padding(
                        horizontal = PinShelfMetrics.HORIZONTAL_PADDING.dp,
                        vertical = PinShelfMetrics.VERTICAL_PADDING.dp,
                    ),
                contentAlignment = Alignment.TopCenter,
            ) {
                Box(Modifier.width(tilesWidth)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(PinShelfMetrics.TILE_SPACING.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        rows.forEachIndexed { i, row ->
                            val title = if (row.isChannel) row.displayTitleForChat else row.displayTitle
                            val label = tileStatuses[i]?.let { stringResource(it.label) }.orEmpty()
                            var menu by remember(row.sessionId) { mutableStateOf(false) }
                            Box {
                                Column(
                                    Modifier
                                        .width(PinShelfMetrics.TILE_WIDTH.dp)
                                        .heightIn(min = (PinShelfMetrics.TILE_BODY_HEIGHT + PinShelfMetrics.LANE).dp)
                                        .combinedClickable(
                                            onClick = { onOpen(row) },
                                            onLongClick = { menu = true },
                                            onLongClickLabel = stringResource(R.string.chats_more_actions),
                                        )
                                        .padding(top = PinShelfMetrics.LANE.dp)
                                        .testTag("pinned-bot:${row.sessionId}")
                                        .semantics(mergeDescendants = true) {
                                            contentDescription = listOf(title, label)
                                                .filter { it.isNotBlank() }
                                                .joinToString(", ")
                                        },
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(PinShelfMetrics.AVATAR_LABEL_SPACING.dp),
                                ) {
                                    // Like iOS, a face never wears a dot; accessibility still hears each state.
                                    if (row.isChannel) ChatIcon(row.faces.orEmpty(), title, PinShelfMetrics.AVATAR_SIZE.dp, row.groupPhoto)
                                    else AgentAvatar(row.sessionId, row.agentRuntime, PinShelfMetrics.AVATAR_SIZE.dp)
                                    Text(
                                        breakablePinLabel(title),
                                        modifier = Modifier.testTag("pinned-bot-label:${row.sessionId}"),
                                        style = IosText.caption.copy(lineBreak = LineBreak.Heading),
                                        color = heading,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        textAlign = TextAlign.Center,
                                    )
                                }
                                BotPreviewMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                    BotConversationPreview(row)
                                    PinAction(row, pinned = true, enabled = enabled) { menu = false; onUnpin(row) }
                                }
                            }
                        }
                    }

                    // Overlay above every face so a bubble can span over an idle neighbor without stealing taps.
                    val density = LocalDensity.current
                    if (bubbleSlots.isNotEmpty()) {
                        Layout(
                            modifier = Modifier
                                .width(tilesWidth)
                                .height((PinShelfMetrics.LANE + PinShelfMetrics.OVERLAP).dp),
                            content = {
                                bubbleSlots.forEach { slot ->
                                    val row = rows[slot.index]
                                    val title = if (row.isChannel) row.displayTitleForChat else row.displayTitle
                                    val slotWidth = (slot.before + PinShelfMetrics.TILE_WIDTH + slot.after).dp
                                    val slotHeight = (PinShelfMetrics.LANE + PinShelfMetrics.OVERLAP).dp
                                    val center = (slot.before + PinShelfMetrics.TILE_WIDTH / 2f).dp
                                    val roomy = slot.before + slot.after > PinShelfMetrics.BUBBLE_EDGE * 2f
                                    PinBubble(
                                        text = if (tileTyping[slot.index]) null else row.lastPost?.text.orEmpty(),
                                        title = title,
                                        center = center,
                                        roomy = roomy,
                                        modifier = Modifier
                                            .size(slotWidth, slotHeight)
                                            .testTag("pin-bubble:${row.sessionId}"),
                                    )
                                }
                            },
                        ) { measurables, constraints ->
                            val heightPx = with(density) { (PinShelfMetrics.LANE + PinShelfMetrics.OVERLAP).dp.roundToPx() }
                            val placeables = measurables.mapIndexed { idx, measurable ->
                                val slot = bubbleSlots[idx]
                                val wPx = with(density) { (slot.before + PinShelfMetrics.TILE_WIDTH + slot.after).dp.roundToPx() }
                                val xPx = with(density) { (slot.index * PinShelfMetrics.PITCH - slot.before).dp.roundToPx() }
                                xPx to measurable.measure(Constraints.fixed(wPx, heightPx))
                            }
                            layout(constraints.maxWidth, heightPx) {
                                placeables.forEach { (x, placeable) -> placeable.placeRelative(x, 0) }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * The newest post over an unread face, iOS iMessage style (`PinShelf.swift` `PinBubble`): up to two
 * lines, its tail centered on the face, its body sliding to stay inside the space lent by neighbors.
 * A `null` [text] means the chat is typing; an empty string means an attachment-only post.
 */
@Composable
private fun PinBubble(
    text: String?,
    title: String,
    center: Dp,
    roomy: Boolean,
    modifier: Modifier = Modifier,
) {
    val dark = LocalDarkTheme.current
    val raised = if (dark) RaisedDark else RaisedLight
    val heading = MaterialTheme.colorScheme.onSurface
    val bodyColor = MaterialTheme.colorScheme.secondary
    val outline = heading.copy(alpha = 0.12f)
    val shadowColor = Color.Black.copy(alpha = if (dark) 0.4f else 0.1f)
    val thinkingLabel = stringResource(R.string.chats_is_thinking, title)
    val density = LocalDensity.current

    val bodyRect = remember { RectF() }

    Layout(
        modifier = modifier.drawBehind {
            if (bodyRect.isEmpty) return@drawBehind
            val rtl = layoutDirection == LayoutDirection.Rtl
            val left = if (rtl) size.width - bodyRect.right else bodyRect.left
            val right = if (rtl) size.width - bodyRect.left else bodyRect.right
            val top = bodyRect.top
            val bottom = bodyRect.bottom
            val centerX = if (rtl) size.width - center.toPx() else center.toPx()
            val cornerPx = PinShelfMetrics.BUBBLE_CORNER.dp.toPx()
            val strokePx = PinShelfMetrics.BUBBLE_STROKE_WIDTH.dp.toPx()
            val tailHalfW = (PinShelfMetrics.BUBBLE_TAIL_WIDTH / 2f).dp.toPx()
            val tailTopY = size.height - PinShelfMetrics.BUBBLE_TAIL_HEIGHT.dp.toPx()
            val tailTipY = size.height
            val shadowRadiusPx = 4.dp.toPx()
            val shadowDyPx = 2.dp.toPx()

            val rect = RectF(left, top, right, bottom)
            val tailFillPath = AndroidPath().apply {
                moveTo(centerX - tailHalfW, tailTopY)
                lineTo(centerX, tailTipY)
                lineTo(centerX + tailHalfW, tailTopY)
                close()
            }
            val tailStrokePath = AndroidPath().apply {
                moveTo(centerX - tailHalfW, tailTopY)
                lineTo(centerX, tailTipY)
                lineTo(centerX + tailHalfW, tailTopY)
            }

            drawIntoCanvas { canvas ->
                val native = canvas.nativeCanvas
                // 1. Soft drop shadow matching iOS `.compositingGroup().shadow(radius: 4, y: 2)`.
                val shadowPaint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
                    style = AndroidPaint.Style.FILL
                    color = raised.toArgb()
                    setShadowLayer(shadowRadiusPx, 0f, shadowDyPx, shadowColor.toArgb())
                }
                native.drawRoundRect(rect, cornerPx, cornerPx, shadowPaint)
                native.drawPath(tailFillPath, shadowPaint)

                // 2. Body fill + outline ring.
                val fillPaint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
                    style = AndroidPaint.Style.FILL
                    color = raised.toArgb()
                }
                val strokePaint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
                    style = AndroidPaint.Style.STROKE
                    color = outline.toArgb()
                    strokeWidth = strokePx
                }
                native.drawRoundRect(rect, cornerPx, cornerPx, fillPaint)
                native.drawRoundRect(rect, cornerPx, cornerPx, strokePaint)

                // 3. Tail fill tucked 0.5dp under the body to hide the bottom stroke, plus open V-stroke.
                native.drawPath(tailFillPath, fillPaint)
                native.drawPath(tailStrokePath, strokePaint)
            }
        },
        content = {
            Row(
                Modifier.padding(
                    horizontal = PinShelfMetrics.BUBBLE_HORIZONTAL_PADDING.dp,
                    vertical = PinShelfMetrics.BUBBLE_VERTICAL_PADDING.dp,
                ),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                when (text) {
                    null -> Box(
                        Modifier
                            .height(15.dp)
                            .semantics { contentDescription = thinkingLabel },
                        contentAlignment = Alignment.Center,
                    ) {
                        TypingDots(size = 5.dp)
                    }
                    "" -> {
                        Icon(
                            painter = painterResource(R.drawable.bot_paperclip),
                            contentDescription = if (roomy) null else stringResource(R.string.convtext_attachment),
                            tint = bodyColor,
                            modifier = Modifier
                                .padding(vertical = 0.5.dp)
                                .size(14.dp),
                        )
                        if (roomy) {
                            Text(
                                stringResource(R.string.convtext_attachment),
                                style = PinBubbleTextStyle,
                                color = bodyColor,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                    else -> {
                        Text(
                            text,
                            style = PinBubbleTextStyle,
                            color = heading,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        },
    ) { measurables, constraints ->
        val slotW = constraints.maxWidth
        val slotH = constraints.maxHeight
        val maxBodyW = minOf(with(density) { PinShelfMetrics.BUBBLE_MAX_WIDTH.dp.roundToPx() }, slotW)
        val bodyPlaceable = measurables.single().measure(
            Constraints(minWidth = 0, maxWidth = maxBodyW, minHeight = 0, maxHeight = Constraints.Infinity),
        )
        val centerPx = with(density) { center.toPx() }
        val bodyX = (centerPx - bodyPlaceable.width / 2f)
            .coerceIn(0f, (slotW - bodyPlaceable.width).toFloat().coerceAtLeast(0f))
        val bodyBottom = slotH - with(density) { (PinShelfMetrics.BUBBLE_TAIL_HEIGHT - PinShelfMetrics.BUBBLE_TAIL_TUCK).dp.toPx() }
        val bodyTop = bodyBottom - bodyPlaceable.height
        bodyRect.set(bodyX, bodyTop, bodyX + bodyPlaceable.width, bodyBottom)
        layout(slotW, slotH) {
            bodyPlaceable.placeRelative(bodyX.roundToInt(), bodyTop.roundToInt())
        }
    }
}

internal enum class PinStatus(val label: Int) {
    Waiting(R.string.pins_needs_input), Running(R.string.pins_running), Unread(R.string.pins_unread);
}

/** A Bot's open questions take priority over turns, including those of its dispatched Tasks. */
internal fun pinStatus(row: AgentConversation, agents: List<AgentConversation>): PinStatus? {
    val botId = if (row.isBot) row.sessionId else row.botId
    val family = if (botId == null) emptySet() else setOf(botId) +
        agents.filter { !it.isBot && it.parentSessionId == botId }.map { it.sessionId }
    val runs = (agents + row).filter { it.sessionId in family }.distinctBy { it.sessionId }
    if (runs.any { agent -> agent.inputRequests.orEmpty().any {
            agent.botOnboarding !in setOf("pending", "active") || it.category != "preference"
        } }) return PinStatus.Waiting
    if (runs.any {
        if (it.agentRuntime != null && it.agentRuntime != "nuphos")
            it.runtimeState?.get("state")?.stringValue == "active" && it.runtimeState["phase"]?.stringValue != "resume_disconnected"
        else it.activeRun != null
    }) return PinStatus.Running
    return PinStatus.Unread.takeIf { row.hasUnreadPosts() }
}
