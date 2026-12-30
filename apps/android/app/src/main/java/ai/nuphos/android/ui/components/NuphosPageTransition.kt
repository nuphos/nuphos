package ai.nuphos.android.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/**
 * The page swap inside a sheet, as Grok Bot's Android draws it: a short crossfade of the whole page, header
 * included (the close X and the Back arrow trade places), with no slide and no parallax. A push and a pop look
 * the same. The new page fades in over [FADE_IN_MS] while the old one is already leaving over [FADE_OUT_MS].
 */
@Composable
fun <T> NuphosSheetPages(state: T, modifier: Modifier = Modifier, content: @Composable (T) -> Unit) {
    AnimatedContent(
        targetState = state,
        modifier = modifier,
        transitionSpec = {
            ContentTransform(
                targetContentEnter = fadeIn(tween(FADE_IN_MS, delayMillis = FADE_DELAY_MS)),
                initialContentExit = fadeOut(tween(FADE_OUT_MS)),
                sizeTransform = SizeTransform(clip = false) { _, _ -> tween(FADE_IN_MS) },
            )
        },
        label = "sheet-pages",
    ) { content(it) }
}

private const val FADE_IN_MS = 120
private const val FADE_OUT_MS = 90
private const val FADE_DELAY_MS = 30
