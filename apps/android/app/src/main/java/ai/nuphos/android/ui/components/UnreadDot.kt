package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

internal val UnreadDotSize = 10.7.dp

/**
 * The ink dot for something unread, the size the chat list uses. It has no words of its own.
 * [ringed] keeps it apart from artwork it overlaps, such as initials drawn in the same ink.
 */
@Composable
internal fun UnreadDot(modifier: Modifier = Modifier, ringed: Boolean = false) {
    val colors = NuphosTheme.colors
    Box(if (ringed) modifier.background(colors.sheet, CircleShape).padding(2.dp) else modifier) {
        Box(Modifier.size(UnreadDotSize).background(colors.textPrimary, CircleShape))
    }
}
