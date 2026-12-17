package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.NuphosDarkColors
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosIconButton] is built from, taken from the toolbar buttons on iOS's login screen. */
object NuphosIconButtonDefaults {
    /** The glass circle you see. */
    val Size: Dp = 44.dp
    /** The side of the area that takes a tap: 48 is what Android asks for, so it is a little larger than the circle. */
    val TouchTarget: Dp = 48.dp
    /** The icon's side: a [content][NuphosIconButton] slot of this size is laid out in the middle of the circle. */
    val IconSize: Dp = 16.dp
    val BorderWidth: Dp = 0.5.dp
    /** The opacity of a pressed button, the dim of an iOS plain button. */
    const val PressedAlpha = 0.5f
    /** The opacity of the icon once the button is disabled. */
    const val DisabledIconAlpha = 0.4f

    /** The circle's fill: a faint wash of white in the dark theme (10%) and of black in the light one (5%), as SwiftUI's `.primary`. */
    @Composable
    fun containerColor(): Color =
        if (NuphosTheme.colors === NuphosDarkColors) Color.White.copy(alpha = 0.10f) else Color.Black.copy(alpha = 0.05f)

    /** The circle's hairline: the same white or black at 8%. */
    @Composable
    fun borderColor(): Color =
        (if (NuphosTheme.colors === NuphosDarkColors) Color.White else Color.Black).copy(alpha = 0.08f)

    /** The icon's color: the primary text color, faded once the button is disabled. */
    @Composable
    fun contentColor(enabled: Boolean): Color =
        NuphosTheme.colors.textPrimary.let { if (enabled) it else it.copy(alpha = DisabledIconAlpha) }

    /** The opacity of a button that is [pressed]: a disabled button doesn't dim any further. */
    fun alphaFor(pressed: Boolean, enabled: Boolean): Float = if (pressed && enabled) PressedAlpha else 1f
}

/**
 * A toolbar button as iOS draws it: a 44 glass circle holding a 16 icon, as `LoginToolbarButton` does
 * today. [contentDescription] is what a screen reader says, so it is required. [content] gets the
 * icon's tint, and dims with the button while it is pressed.
 *
 * The tap area is 48 across, a little more than the circle, so the button takes 2 more on each side
 * than the login screen's does. Built on Compose foundation and [NuphosTheme] only, so it has no
 * ripple.
 */
@Composable
fun NuphosIconButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
    content: @Composable (tint: Color) -> Unit,
) {
    val source = interactionSource ?: remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Box(
        modifier = modifier
            .size(NuphosIconButtonDefaults.TouchTarget)
            .alpha(NuphosIconButtonDefaults.alphaFor(pressed, enabled))
            .clickable(
                interactionSource = source,
                indication = null,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .semantics { this.contentDescription = contentDescription },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(NuphosIconButtonDefaults.Size)
                .background(NuphosIconButtonDefaults.containerColor(), CircleShape)
                .border(NuphosIconButtonDefaults.BorderWidth, NuphosIconButtonDefaults.borderColor(), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(NuphosIconButtonDefaults.IconSize)) {
                content(NuphosIconButtonDefaults.contentColor(enabled))
            }
        }
    }
}

@Composable
private fun PreviewIcon(tint: Color) {
    Image(painterResource(R.drawable.login_chevron_left), contentDescription = null, colorFilter = ColorFilter.tint(tint))
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosIconButtonPreview() {
    NuphosTheme(darkTheme = false) {
        Row(Modifier.padding(20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosIconButton(onClick = {}, contentDescription = "Back") { PreviewIcon(it) }
            NuphosIconButton(onClick = {}, contentDescription = "Back", enabled = false) { PreviewIcon(it) }
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosIconButtonDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Row(Modifier.padding(20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosIconButton(onClick = {}, contentDescription = "Back") { PreviewIcon(it) }
            NuphosIconButton(onClick = {}, contentDescription = "Back", enabled = false) { PreviewIcon(it) }
        }
    }
}
