package ai.nuphos.android.ui.chats

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.AnchoredDraggableState
import androidx.compose.foundation.gestures.DraggableAnchors
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.anchoredDraggable
import androidx.compose.foundation.gestures.animateTo
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import ai.nuphos.android.ui.agent.ConversationRowInteractions
import ai.nuphos.android.ui.theme.IosText
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlin.math.roundToInt

/** One button a swipe reveals: iOS's grey with an icon, or [color] (a destructive red) with its word only. */
internal class BotSwipeAction(val id: String, val label: String, val icon: Painter?, val enabled: Boolean = true,
    val color: Color? = null, val invoke: () -> Unit)

private enum class Swipe { Leading, Closed, Trailing }

/** iOS's swipe button: 74pt wide. */
private val SwipeButtonWidth = 74.dp

/**
 * iOS's Bots row swipes (AgentPage.swift `swipeActions`): Pin on the leading edge, Archive on the
 * trailing one, neither with a full swipe. A swipe only reveals its button; a tap on it acts.
 * One row is open at a time, in [interactions].
 */
@Composable
internal fun BotRowSwipe(
    id: String,
    leading: BotSwipeAction?,
    trailing: BotSwipeAction?,
    interactions: ConversationRowInteractions,
    accessibilityActions: List<Pair<String, () -> Unit>>,
    content: @Composable () -> Unit,
) {
    val drag = remember(id) { AnchoredDraggableState(Swipe.Closed) }
    val source = remember(id) { MutableInteractionSource() }
    val dragging by source.collectIsDraggedAsState()
    val density = LocalDensity.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val active = interactions.revealedId == id
    val latestActive by rememberUpdatedState(active)
    val latestDragging by rememberUpdatedState(dragging)
    DisposableEffect(id, interactions) {
        onDispose { if (interactions.revealedId == id) interactions.dismiss() }
    }
    LaunchedEffect(dragging) { if (dragging) interactions.reveal(id) }
    LaunchedEffect(active, dragging) { if (!active && !dragging) drag.animateTo(Swipe.Closed) }
    LaunchedEffect(drag) {
        snapshotFlow { drag.settledValue }.distinctUntilChanged().collect {
            if (it == Swipe.Closed && latestActive && !latestDragging) interactions.dismiss()
        }
    }
    val width = with(density) { SwipeButtonWidth.toPx() }
    // Absolute offsets: the leading edge is on the right in a right-to-left layout.
    val sign = if (rtl) -1f else 1f
    SideEffect {
        drag.updateAnchors(DraggableAnchors {
            Swipe.Closed at 0f
            if (leading != null) Swipe.Leading at width * sign
            if (trailing != null) Swipe.Trailing at -width * sign
        })
    }
    val offset = drag.offset.takeUnless { it.isNaN() } ?: 0f
    Box(Modifier.fillMaxWidth().height(IntrinsicSize.Min)
        .onGloballyPositioned { if (active) interactions.bounds = it.boundsInRoot() }
        .semantics {
            customActions = accessibilityActions.map { (label, invoke) ->
                CustomAccessibilityAction(label) { interactions.dismiss(); invoke(); true }
            }
        }) {
        fun Modifier.button(action: BotSwipeAction) = this.fillMaxHeight().width(SwipeButtonWidth)
            .background(action.color ?: Color(0xFF8E8E93))
            .clickable(enabled = action.enabled) { interactions.dismiss(); action.invoke() }
            .testTag("swipe-${action.id}:$id")
        val showLeading = offset * sign > 0.5f
        val showTrailing = offset * sign < -0.5f
        if (leading != null && showLeading) SwipeButton(leading, Modifier.align(Alignment.CenterStart).button(leading))
        if (trailing != null && showTrailing) SwipeButton(trailing, Modifier.align(Alignment.CenterEnd).button(trailing))
        Box(Modifier.fillMaxWidth()
            .absoluteOffset { IntOffset(offset.roundToInt(), 0) }
            .anchoredDraggable(drag, Orientation.Horizontal, interactionSource = source,
                enabled = leading != null || trailing != null)
            .testTag("bot-swipe:$id")) { content() }
    }
}

@Composable
private fun SwipeButton(action: BotSwipeAction, modifier: Modifier) {
    val contentColor = if (action.color != null) androidx.compose.material3.MaterialTheme.colorScheme.onError else Color.White
    Column(modifier.padding(horizontal = 4.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        action.icon?.let {
            Icon(it, null, tint = contentColor, modifier = Modifier.size(20.dp))
            Spacer(Modifier.height(4.dp))
        }
        Text(action.label, color = contentColor, style = if (action.icon == null) IosText.body else IosText.footnote, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

