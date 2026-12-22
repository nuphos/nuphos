package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.systemBars
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection

/**
 * A page frame with a [topBar] over its content and a [bottomBar] under it, filled with
 * [containerColor]. It keeps the slots of Material's `Scaffold` that the app uses, and works out
 * [content]'s padding the same way: the bar's height where there is a bar, [contentWindowInsets]
 * where there isn't, and the insets on the sides. The bars draw over the content, so content can
 * scroll under a translucent bar.
 */
@Composable
fun NuphosScaffold(
    modifier: Modifier = Modifier,
    topBar: @Composable () -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    containerColor: Color = NuphosTheme.colors.canvas,
    contentWindowInsets: WindowInsets = WindowInsets.systemBars,
    content: @Composable (PaddingValues) -> Unit,
) {
    CompositionLocalProvider(LocalContentColor provides NuphosTheme.colors.textPrimary) {
        SubcomposeLayout(modifier.background(containerColor)) { constraints ->
            val width = constraints.maxWidth
            val height = constraints.maxHeight
            val loose = constraints.copy(minWidth = 0, minHeight = 0)
            val top = subcompose(ScaffoldSlot.Top, topBar).map { it.measure(loose) }
            val topHeight = top.maxOfOrNull { it.height } ?: 0
            val bottom = subcompose(ScaffoldSlot.Bottom, bottomBar).map { it.measure(loose) }
            val bottomHeight = bottom.maxOfOrNull { it.height } ?: 0
            val ltr = layoutDirection == LayoutDirection.Ltr
            val padding = PaddingValues(
                start = (if (ltr) contentWindowInsets.getLeft(this, layoutDirection) else contentWindowInsets.getRight(this, layoutDirection)).toDp(),
                end = (if (ltr) contentWindowInsets.getRight(this, layoutDirection) else contentWindowInsets.getLeft(this, layoutDirection)).toDp(),
                top = (if (topHeight > 0) topHeight else contentWindowInsets.getTop(this)).toDp(),
                bottom = (if (bottomHeight > 0) bottomHeight else contentWindowInsets.getBottom(this)).toDp(),
            )
            val body = subcompose(ScaffoldSlot.Content) { content(padding) }
                .map { it.measure(Constraints(maxWidth = width, maxHeight = height)) }
            layout(width, height) {
                body.forEach { it.place(0, 0) }
                top.forEach { it.place(0, 0) }
                bottom.forEach { it.place(0, height - bottomHeight) }
            }
        }
    }
}

private enum class ScaffoldSlot { Top, Bottom, Content }
