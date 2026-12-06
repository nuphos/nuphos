package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/** How far a swipe must pull a post for it to reply, as in Messages and iOS `swipePull` (TranscriptList.swift:515). */
internal val SWIPE_PULL = 60.dp

/** A swipe that starts this close to the screen's edge is the system's back gesture, as iOS (TranscriptList.swift:522). */
internal val SWIPE_EDGE = 24.dp

/** How far a drag of [dx] pulls the post: one to one up to [pull], then a quarter, so it resists (TranscriptList.swift:533-534). */
internal fun swipePull(dx: Float, pull: Float): Float {
    val d = dx.coerceAtLeast(0f)
    return if (d < pull) d else pull + (d - pull) * 0.25f
}

/**
 * Swiping a post toward the reading end replies to it, as iOS (TranscriptList.swift:517-547): a horizontal
 * drag clear of the screen's edge pulls the row, a reply arrow comes out from under it and fades in with
 * the pull, a light tick at 60dp, and letting go past 60 replies. The row springs back either way.
 */
@Composable
internal fun SwipeToReply(enabled: Boolean, onReply: () -> Unit, content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val pullPx = with(density) { SWIPE_PULL.toPx() }
    val edgePx = with(density) { SWIPE_EDGE.toPx() }
    val pull = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val window = LocalWindowInfo.current
    val reply by rememberUpdatedState(onReply)
    var start by remember { mutableFloatStateOf(0f) }
    // Turned off mid-drag (the post starts sending): the gesture goes with it, so the row springs back here.
    LaunchedEffect(enabled) { if (!enabled && pull.value != 0f) pull.animateTo(0f, spring(dampingRatio = 0.8f, stiffness = 440f)) }
    Box(Modifier.fillMaxWidth()
        .onGloballyPositioned { start = it.positionInWindow().x }
        .then(if (!enabled) Modifier else Modifier.pointerInput(rtl, pullPx, edgePx) {
            val sign = if (rtl) -1f else 1f
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                // Started clear of the edge, where the system's back swipe begins.
                val x = start + down.position.x
                if ((if (rtl) window.containerSize.width - x else x) <= edgePx) return@awaitEachGesture
                // Claimed only once it is clearly sideways, toward the reading end; otherwise the list scrolls.
                var moved = Offset.Zero
                while (true) {
                    val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: return@awaitEachGesture
                    if (!change.pressed || change.isConsumed) return@awaitEachGesture
                    moved += change.positionChange()
                    if (moved.getDistance() > viewConfiguration.touchSlop) {
                        if (moved.x * sign > abs(moved.y) * 1.5f) { change.consume(); break } else return@awaitEachGesture
                    }
                }
                var dx = moved.x * sign
                var released = false
                // The last pull this gesture set: the tick compares with it, not with the Animatable, whose snap lands later.
                var last = 0f
                while (true) {
                    val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                    if (!change.pressed) { released = true; break }
                    dx += change.positionChange().x * sign
                    change.consume()
                    val next = swipePull(dx, pullPx)
                    if (next >= pullPx && last < pullPx) haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                    last = next
                    scope.launch { pull.snapTo(next) }
                }
                if (released && swipePull(dx, pullPx) >= pullPx) reply()
                // iOS springs back over 0.3s with a 0.2 bounce.
                scope.launch { pull.animateTo(0f, spring(dampingRatio = 0.8f, stiffness = 440f)) }
            }
        })
        .testTag("channel-swipe")) {
        val now = pull.value
        if (now > 0f) {
            val reached = now >= pullPx
            // iOS `arrowshape.turn.up.left.circle.fill`, 24pt, under the row: muted until it would reply, then the heading colour.
            val tint = if (reached) MaterialTheme.colorScheme.onSurface else LocalMuted.current
            Box(Modifier.align(Alignment.CenterStart)
                .offset { IntOffset((min(now, pullPx) - 28.dp.toPx() - 12.dp.toPx()).roundToInt(), 0) }
                .alpha(min(now / pullPx, 1f)).size(24.dp).background(tint, CircleShape).testTag("channel-swipe-arrow"),
                contentAlignment = Alignment.Center) {
                Icon(Icons.AutoMirrored.Filled.Reply, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.surface)
            }
        }
        Box(Modifier.offset { IntOffset(now.roundToInt(), 0) }) { content() }
    }
}
