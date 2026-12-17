package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** How a [NuphosIconButton] looks: just its icon, or the icon on a sunken disc. */
enum class NuphosIconButtonStyle { Plain, Filled }

object NuphosIconButtonDefaults {
    /** The button's side, which is also the touch target Android asks for. */
    val Size: Dp = 48.dp
    /** The opacity of a pressed button, the dim of an iOS plain button. */
    const val PressedAlpha = 0.5f

    /** The icon's color: the primary text color while it works, muted once it is disabled. */
    @Composable
    fun contentColor(enabled: Boolean): Color =
        if (enabled) NuphosTheme.colors.textPrimary else NuphosTheme.colors.textTertiary

    /** The opacity of a button that is [pressed]: a disabled button doesn't dim any further. */
    fun alphaFor(pressed: Boolean, enabled: Boolean): Float = if (pressed && enabled) PressedAlpha else 1f
}

/**
 * A round button holding an icon, for a toolbar or beside a field. [contentDescription] is what a
 * screen reader says, so it is required. [content] gets the icon's tint, and dims with the button
 * while it is pressed.
 *
 * Built on Compose foundation and [NuphosTheme] only, so it has no ripple.
 */
@Composable
fun NuphosIconButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    style: NuphosIconButtonStyle = NuphosIconButtonStyle.Plain,
    interactionSource: MutableInteractionSource? = null,
    content: @Composable (tint: Color) -> Unit,
) {
    val source = interactionSource ?: remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Box(
        modifier = modifier
            .size(NuphosIconButtonDefaults.Size)
            .alpha(NuphosIconButtonDefaults.alphaFor(pressed, enabled))
            .clip(CircleShape)
            .then(if (style == NuphosIconButtonStyle.Filled) Modifier.background(NuphosTheme.colors.sunken) else Modifier)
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
        content(NuphosIconButtonDefaults.contentColor(enabled))
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosIconButtonPreview() {
    NuphosTheme(darkTheme = false) {
        Row(Modifier.padding(20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosIconButton(onClick = {}, contentDescription = "Back") { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Back", enabled = false) { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Add", style = NuphosIconButtonStyle.Filled) { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Add", style = NuphosIconButtonStyle.Filled, enabled = false) { tint -> PreviewDot(tint, 20.dp) }
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosIconButtonDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Row(Modifier.padding(20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosIconButton(onClick = {}, contentDescription = "Back") { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Add", style = NuphosIconButtonStyle.Filled) { tint -> PreviewDot(tint, 20.dp) }
        }
    }
}
