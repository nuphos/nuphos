package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

/**
 * The numbers [NuphosMenu] is built from.
 *
 * Where the repository draws a menu itself these are its numbers; the rest are what iOS's system
 * `Menu` and `.contextMenu` (every menu in `apps/ios` is one: `OnboardingLanguageMenu`, the
 * ellipsis menus on the Runtimes and Team members pages) show at the default text size:
 * - Surface: `Theme.raised` with a `Theme.hairline` ring at `Theme.Radius.card` (14), the
 *   `raisedCard()` look in `apps/ios/Shared/Theme.swift`, lifted by a soft shadow.
 * - Rows: 44 tall (iOS's minimum touch row), `.body` (17) text, `Theme.Space.large` (16) at the
 *   sides and `Theme.Space.medium` (12) between the text and an icon.
 * - A row that is the current choice ends with a checkmark (the `Label(_, systemImage: "checkmark")`
 *   in `OnboardingLanguageMenu`); a destructive row (`Button(role: .destructive)`) is `Theme.danger`.
 * - A group is split from the next by a band, as SwiftUI's `Divider()` in a `Menu` (the Runtimes
 *   page puts one before "Delete computer"), drawn at `Theme.Space.small` (8) in `Theme.separator`.
 */
object NuphosMenuDefaults {
    val RowMinHeight: Dp = 44.dp
    val MinWidth: Dp = 200.dp
    val MaxWidth: Dp = 280.dp
    /** The side of a row's icon. */
    val IconSize: Dp = 20.dp
    val BorderWidth: Dp = 1.dp
    val ShadowElevation: Dp = 8.dp
    /** The black of the shadow's ambient and spot light. */
    const val ShadowAlpha = 0.12f
    /** The room the popup keeps around the menu so its shadow is not cut off at the window's edge. */
    val ShadowInset: Dp = 12.dp
    /** The air between the anchor and the menu. */
    val AnchorGap: Dp = 4.dp
    /** The least the menu keeps from the screen's edge. */
    val ScreenMargin: Dp = 8.dp
    /** The opacity of the `Theme.separator` / `Theme.hairline` wash (`heading.opacity(0.08)`). */
    const val WashAlpha = 0.08f
    /** The opacity of a disabled row. */
    const val DisabledAlpha = 0.4f
    /** Where an opening menu starts its scale from, and how small it starts. */
    const val InitialScale = 0.92f

    /**
     * Where the popup window goes so the menu hangs from [anchor]: below it, starting at its start
     * edge, and flipped to its end edge or above it when that is what keeps the menu on screen.
     * The window is [inset] larger than the menu on every side (for the shadow), and the menu keeps
     * [margin] from the screen's edges and [gap] from the anchor. All values are pixels.
     */
    fun position(
        anchor: IntRect,
        window: IntSize,
        popup: IntSize,
        inset: Int,
        gap: Int,
        margin: Int,
        ltr: Boolean = true,
    ): IntOffset {
        val menuWidth = popup.width - 2 * inset
        val menuHeight = popup.height - 2 * inset
        val startAligned = if (ltr) anchor.left else anchor.right - menuWidth
        val endAligned = if (ltr) anchor.right - menuWidth else anchor.left
        val fitsAtStart = startAligned >= margin && startAligned + menuWidth <= window.width - margin
        var x = if (fitsAtStart) startAligned else endAligned
        x = x.coerceAtMost(window.width - margin - menuWidth).coerceAtLeast(margin)

        val below = anchor.bottom + gap
        val above = anchor.top - gap - menuHeight
        var y = when {
            below + menuHeight <= window.height - margin -> below
            above >= margin -> above
            else -> below
        }
        y = y.coerceAtMost(window.height - margin - menuHeight).coerceAtLeast(margin)
        return IntOffset(x - inset, y - inset)
    }
}

/**
 * A drop-down menu as iOS draws a `Menu`: a rounded raised card with a hairline ring and a soft
 * shadow, holding [NuphosMenuItem]s and [NuphosMenuDivider]s. Put it in the same `Box` as the
 * control that opens it; it hangs from that control and flips to stay on screen.
 *
 * It is shown while [expanded] and calls [onDismissRequest] for a tap outside it or the back
 * gesture. A [NuphosMenuItem] does not close the menu, so its `onClick` should set [expanded] to
 * false. Built on Compose foundation and [NuphosTheme] only (no Material menu), it fades and
 * scales in over [NuphosMotion.MENU] ms and scrolls when the screen is too short for it.
 */
@Composable
fun NuphosMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val visible = remember { MutableTransitionState(false) }
    visible.targetState = expanded
    if (!visible.currentState && !visible.targetState) return

    val density = LocalDensity.current
    val position = remember(density) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize,
            ): IntOffset = NuphosMenuDefaults.position(
                anchor = anchorBounds,
                window = windowSize,
                popup = popupContentSize,
                inset = with(density) { NuphosMenuDefaults.ShadowInset.roundToPx() },
                gap = with(density) { NuphosMenuDefaults.AnchorGap.roundToPx() },
                margin = with(density) { NuphosMenuDefaults.ScreenMargin.roundToPx() },
                ltr = layoutDirection == LayoutDirection.Ltr,
            )
        }
    }
    Popup(
        popupPositionProvider = position,
        onDismissRequest = onDismissRequest,
        properties = PopupProperties(focusable = true),
    ) {
        val origin = TransformOrigin(0.5f, 0f)
        AnimatedVisibility(
            visibleState = visible,
            enter = fadeIn(tween(NuphosMotion.MENU, easing = NuphosMotion.easeOut)) +
                scaleIn(tween(NuphosMotion.MENU, easing = NuphosMotion.easeOut), NuphosMenuDefaults.InitialScale, origin),
            exit = fadeOut(tween(NuphosMotion.MENU, easing = NuphosMotion.easeIn)) +
                scaleOut(tween(NuphosMotion.MENU, easing = NuphosMotion.easeIn), NuphosMenuDefaults.InitialScale, origin),
            label = "menu",
        ) {
            NuphosMenuSurface(modifier.padding(NuphosMenuDefaults.ShadowInset), content)
        }
    }
}

/** The menu's card, apart from the popup, so a preview can draw it. */
@Composable
internal fun NuphosMenuSurface(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = NuphosTheme.shapes.card
    Column(
        modifier = modifier
            .shadow(
                NuphosMenuDefaults.ShadowElevation,
                shape,
                ambientColor = Color.Black.copy(alpha = NuphosMenuDefaults.ShadowAlpha),
                spotColor = Color.Black.copy(alpha = NuphosMenuDefaults.ShadowAlpha),
            )
            .background(NuphosTheme.colors.raised, shape)
            .border(NuphosMenuDefaults.BorderWidth, NuphosTheme.colors.textPrimary.copy(alpha = NuphosMenuDefaults.WashAlpha), shape)
            .clip(shape)
            .widthIn(min = NuphosMenuDefaults.MinWidth, max = NuphosMenuDefaults.MaxWidth)
            .width(IntrinsicSize.Max)
            .verticalScroll(rememberScrollState()),
        content = content,
    )
}

/**
 * A row of a [NuphosMenu]: [text] with an optional [leadingIcon] and [trailingIcon] (each gets the
 * row's text color to tint with) and a [supportingText] line under it, as a role picker explains
 * what each role may do. Only a choice row passes [selected]: when true, the current choice of a list,
 * it ends with a checkmark in place of [trailingIcon]; either way it is announced as selected or not.
 * An action row leaves it null, so a screen reader does not call it "Not selected". A [destructive] row is drawn
 * in the danger color. A disabled row is dimmed and does not take taps.
 */
@Composable
fun NuphosMenuItem(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    leadingIcon: (@Composable (tint: Color) -> Unit)? = null,
    trailingIcon: (@Composable (tint: Color) -> Unit)? = null,
    supportingText: String? = null,
    selected: Boolean? = null,
    destructive: Boolean = false,
    enabled: Boolean = true,
) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val tint = if (destructive) NuphosTheme.colors.danger else NuphosTheme.colors.textPrimary
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = NuphosMenuDefaults.RowMinHeight)
            .background(if (pressed && enabled) NuphosTheme.colors.textPrimary.copy(alpha = NuphosMenuDefaults.WashAlpha) else Color.Transparent)
            .alpha(if (enabled) 1f else NuphosMenuDefaults.DisabledAlpha)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .then(if (selected != null) Modifier.semantics { this.selected = selected } else Modifier)
            .padding(horizontal = NuphosTheme.spacing.large, vertical = NuphosTheme.spacing.small),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leadingIcon != null) {
            Box(Modifier.size(NuphosMenuDefaults.IconSize), contentAlignment = Alignment.Center) { leadingIcon(tint) }
            Spacer(Modifier.size(NuphosTheme.spacing.medium))
        }
        Column(Modifier.weight(1f)) {
            Text(text, style = IosText.body, color = tint, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (supportingText != null) {
                Text(supportingText, style = IosText.caption, color = NuphosTheme.colors.textSecondary)
            }
        }
        if (selected == true || trailingIcon != null) {
            Spacer(Modifier.size(NuphosTheme.spacing.medium))
            Box(Modifier.size(NuphosMenuDefaults.IconSize), contentAlignment = Alignment.Center) {
                if (selected == true) {
                    Image(painterResource(R.drawable.team_lucide_check), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                } else {
                    trailingIcon?.invoke(tint)
                }
            }
        }
    }
}

/** The band between two groups of a [NuphosMenu]'s rows, as SwiftUI's `Divider()` in a `Menu`. */
@Composable
fun NuphosMenuDivider(modifier: Modifier = Modifier) {
    Spacer(
        modifier
            .fillMaxWidth()
            .height(NuphosTheme.spacing.small)
            .background(NuphosTheme.colors.textPrimary.copy(alpha = NuphosMenuDefaults.WashAlpha)),
    )
}

@Composable
private fun PreviewMenu() {
    NuphosMenuSurface(Modifier.padding(20.dp)) {
        NuphosMenuItem("English", onClick = {}, selected = true)
        NuphosMenuItem("繁體中文", onClick = {})
        NuphosMenuItem("Open in chat", onClick = {}, leadingIcon = { tint ->
            Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
        })
        NuphosMenuDivider()
        NuphosMenuItem("Mark as unplanned", onClick = {}, destructive = true)
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosMenuPreview() {
    NuphosTheme(darkTheme = false) { PreviewMenu() }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosMenuDarkPreview() {
    NuphosTheme(darkTheme = true) { PreviewMenu() }
}
