package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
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

/**
 * A round [avatar] of [size] with the dot centred on its edge at the top right, as on iOS.
 * A 2dp gap cut out of the avatar keeps the dot apart from artwork in the same ink and shows whatever is behind.
 */
@Composable
internal fun UnreadAvatar(unread: Boolean, size: Dp, dotModifier: Modifier = Modifier, avatar: @Composable () -> Unit) {
    // How far the avatar's edge is from its box's top and right sides at 45 degrees.
    val inset = size * 0.1464f
    Box {
        Box(
            if (!unread) Modifier else Modifier
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithContent {
                    drawContent()
                    val side = inset.toPx()
                    val x = if (layoutDirection == LayoutDirection.Ltr) this.size.width - side else side
                    drawCircle(Color.Black, (UnreadDotSize / 2 + 2.dp).toPx(), Offset(x, side), blendMode = BlendMode.Clear)
                },
        ) { avatar() }
        val shift = UnreadDotSize / 2 - inset
        if (unread) UnreadDot(Modifier.align(Alignment.TopEnd).offset(x = shift, y = -shift).then(dotModifier))
    }
}
