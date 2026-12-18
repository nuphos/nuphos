package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

/** One line of a [NuphosMenu]. */
internal class NuphosMenuItem(val id: String, val label: String, @DrawableRes val icon: Int, val invoke: () -> Unit)

/** iOS's context menu: a raised card under what was held, or over it when there is no room. Back or a tap outside closes it. */
@Composable
internal fun NuphosMenu(expanded: Boolean, items: List<NuphosMenuItem>, onDismiss: () -> Unit) {
    val shown = remember { MutableTransitionState(false) }
    shown.targetState = expanded
    if (!shown.currentState && !shown.targetState) return
    val gap = with(LocalDensity.current) { 8.dp.roundToPx() }
    Popup(remember(gap) { BesideAnchor(gap) }, onDismissRequest = onDismiss, properties = PopupProperties(focusable = true)) {
        AnimatedVisibility(
            shown,
            enter = fadeIn(tween(NuphosMotion.MENU, easing = NuphosMotion.easeOut)) + scaleIn(tween(NuphosMotion.MENU, easing = NuphosMotion.easeOut), 0.94f),
            exit = fadeOut(tween(NuphosMotion.MENU, easing = NuphosMotion.easeIn)) + scaleOut(tween(NuphosMotion.MENU, easing = NuphosMotion.easeIn), 0.94f),
        ) {
            Column(
                Modifier.padding(8.dp).shadow(8.dp, NuphosTheme.shapes.card).clip(NuphosTheme.shapes.card).background(NuphosTheme.colors.raised)
                    .border(1.dp, IosColor.outline, NuphosTheme.shapes.card).width(IntrinsicSize.Max).widthIn(min = 180.dp, max = 280.dp),
            ) {
                items.forEach { item ->
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).pressable { onDismiss(); item.invoke() }
                            .padding(horizontal = 16.dp, vertical = 8.dp).testTag("menu.${item.id}"),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(painterResource(item.icon), null, Modifier.size(16.dp), tint = NuphosTheme.colors.textPrimary)
                        Text(item.label, style = IosText.body, color = NuphosTheme.colors.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

private class BesideAnchor(private val gap: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val x = if (layoutDirection == LayoutDirection.Ltr) anchorBounds.left + gap else anchorBounds.right - popupContentSize.width - gap
        val below = anchorBounds.bottom
        val y = if (below + popupContentSize.height <= windowSize.height) below else anchorBounds.top - popupContentSize.height
        return IntOffset(x.coerceIn(0, (windowSize.width - popupContentSize.width).coerceAtLeast(0)), y.coerceAtLeast(0))
    }
}
