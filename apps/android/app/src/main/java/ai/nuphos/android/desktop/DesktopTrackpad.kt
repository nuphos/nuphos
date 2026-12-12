package ai.nuphos.android.desktop

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import kotlinx.coroutines.*
import kotlin.math.abs

/** Relative input surface. Finger-count changes never move the remote pointer. */
@Composable
internal fun DesktopTrackpad(session: DesktopSession, viewportScale: Float = 1f, modifier: Modifier = Modifier.height(160.dp)) {
    val scale by rememberUpdatedState(viewportScale.coerceIn(1f,4f))
    val scope = rememberCoroutineScope()
    var momentum by remember { mutableStateOf<Job?>(null) }
    DisposableEffect(session) { onDispose { momentum?.cancel() } }
    Box(modifier.fillMaxWidth()
        .background(androidx.compose.ui.graphics.Color(0xFF141414), androidx.compose.foundation.shape.RoundedCornerShape(14.dp))
        .pointerInput(session, session.controlling, session.phase) {
            if (!session.controlling || session.phase != DesktopSession.Phase.Live) return@pointerInput
            var wheel = Offset.Zero
            fun scroll(delta: Offset) {
                wheel += delta
                fun step(mask: Int) {
                    val point = session.pointerLocation
                    session.pointer(point.x, point.y, mask)
                    session.pointer(point.x, point.y, 0)
                }
                while (abs(wheel.y) >= 24f) {
                    step(if (wheel.y > 0f) 8 else 16)
                    wheel = wheel.copy(y = wheel.y - if (wheel.y > 0f) 24f else -24f)
                }
                while (abs(wheel.x) >= 24f) {
                    step(if (wheel.x > 0f) 32 else 64)
                    wheel = wheel.copy(x = wheel.x - if (wheel.x > 0f) 24f else -24f)
                }
            }
            try {
                awaitEachGesture {
                    val first = awaitFirstDown(requireUnconsumed = false)
                    first.consume()
                    val began = first.uptimeMillis
                    var fingers = 1
                    var maximum = 1
                    var travel = 0f
                    var dragging = false
                    var velocity = Offset.Zero
                    var lastMove = began
                    wheel = Offset.Zero
                    momentum?.cancel()
                    do {
                        val event = awaitPointerEvent()
                        val pressed = event.changes.filter { it.pressed }
                        val count = pressed.size
                        maximum = maxOf(maximum, count)
                        val now = event.changes.first().uptimeMillis
                        if (count == fingers && count > 0) {
                            val delta = pressed.map { it.position - it.previousPosition }
                                .fold(Offset.Zero) { sum, value -> sum + value } / count.toFloat()
                            if (delta != Offset.Zero) {
                                if (count == 1 && maximum == 1) {
                                    if (now - began >= 450 && travel < viewConfiguration.touchSlop) dragging = true
                                    val gain = 1.25f * session.width / scale / size.width.coerceAtLeast(1)
                                    val point = session.pointerLocation + delta * gain
                                    session.pointer(point.x.coerceIn(0f, (session.width - 1).coerceAtLeast(0).toFloat()),
                                        point.y.coerceIn(0f, (session.height - 1).coerceAtLeast(0).toFloat()), if (dragging) 1 else 0)
                                } else if (count >= 2) {
                                    scroll(delta)
                                    val elapsed = (now - lastMove).coerceAtLeast(1).toFloat()
                                    velocity = velocity * 0.4f + delta / elapsed * 0.6f
                                }
                                travel += delta.getDistance()
                                lastMove = now
                            }
                        } else if (count > fingers) velocity = Offset.Zero
                        event.changes.forEach { it.consume() }
                        fingers = count
                    } while (fingers > 0)
                    val point = session.pointerLocation
                    if (dragging) session.pointer(point.x, point.y, 0)
                    else if (travel < viewConfiguration.touchSlop && eventTime() - began < 350) {
                        session.pointer(point.x, point.y, if (maximum >= 2) 4 else 1)
                        session.pointer(point.x, point.y, 0)
                    } else if (maximum >= 2 && eventTime() - lastMove < 50 && velocity.getDistance() > 0.05f) {
                        momentum = scope.launch {
                            var speed = velocity
                            while (isActive && speed.getDistance() > 0.02f && session.controlling && session.phase == DesktopSession.Phase.Live) {
                                delay(16)
                                scroll(speed * 16f)
                                speed *= 0.90f
                            }
                        }
                    }
                }
            } finally {
                momentum?.cancel()
                val point = session.pointerLocation
                session.pointer(point.x, point.y, 0)
            }
        }, contentAlignment = Alignment.Center) {
        Text(stringResource(R.string.shell_desktop_trackpad), style = MaterialTheme.typography.bodySmall, color = androidx.compose.ui.graphics.Color(0xFFAAAAAA), textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.padding(horizontal = 12.dp))
    }
}

private fun androidx.compose.ui.input.pointer.AwaitPointerEventScope.eventTime(): Long =
    currentEvent.changes.first().uptimeMillis
