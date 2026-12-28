package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

internal val UnreadDotSize = 10.7.dp

/** The ink dot for something unread, the size the chat list uses. It has no words of its own. */
@Composable
internal fun UnreadDot(modifier: Modifier = Modifier) {
    Box(modifier.size(UnreadDotSize).background(NuphosTheme.colors.textPrimary, CircleShape))
}

/** From the centre of a round avatar of [size] to its edge at the top right, along each axis: the dot is centred there. */
internal fun unreadDotShift(size: Dp): Dp = size * 0.3536f

/**
 * Cuts a 2dp gap for the dot out of a round avatar, as on iOS.
 * The gap keeps the dot apart from artwork in the same ink and shows whatever is behind the avatar.
 */
internal fun Modifier.unreadGap(): Modifier = this
    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    .drawWithContent {
        drawContent()
        val shift = unreadDotShift(size.width.toDp()).toPx()
        val x = if (layoutDirection == LayoutDirection.Ltr) center.x + shift else center.x - shift
        drawCircle(Color.Black, (UnreadDotSize / 2 + 2.dp).toPx(), Offset(x, center.y - shift), blendMode = BlendMode.Clear)
    }
