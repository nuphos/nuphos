package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosButton] is built from, taken from iOS's `DesignPrimaryButtonStyle`. */
object NuphosButtonDefaults {
    /** The button's height at least; the same 48 as iOS, which is also Android's touch target. */
    val MinHeight: Dp = 48.dp
    val ContentPadding = PaddingValues(horizontal = 16.dp)
    /** The space between an icon and the label. */
    val IconSpacing: Dp = 12.dp
    /** What the button shrinks to while it is pressed. */
    const val PressedScale = 0.97f

    /** The label style: callout, medium weight. */
    val TextStyle: TextStyle = IosText.callout.copy(fontWeight = FontWeight.Medium)

    /** The fill of the button: the ink while it works, the sunken surface once it is disabled. */
    @Composable
    fun containerColor(enabled: Boolean): Color =
        if (enabled) NuphosTheme.colors.actionPrimary else NuphosTheme.colors.sunken

    /** The label's color: the inverse of the ink while it works, muted once it is disabled. */
    @Composable
    fun contentColor(enabled: Boolean): Color =
        if (enabled) NuphosTheme.colors.textInverse else NuphosTheme.colors.textTertiary

    /** The scale of a button that is [pressed]: a disabled button doesn't move. */
    fun scaleFor(pressed: Boolean, enabled: Boolean): Float = if (pressed && enabled) PressedScale else 1f
}

/**
 * The primary button: an ink-filled rounded rectangle with an inverse label, as iOS's
 * `DesignPrimaryButtonStyle`. It shrinks a little while pressed and turns sunken and muted when
 * [enabled] is false. [content] is laid out in a centered row and drawn in the button's label style
 * and color; read [NuphosButtonDefaults.contentColor] for an icon that isn't tinted by itself.
 *
 * Built on Compose foundation and [NuphosTheme] only, so it has no ripple.
 */
@Composable
fun NuphosButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentPadding: PaddingValues = NuphosButtonDefaults.ContentPadding,
    interactionSource: MutableInteractionSource? = null,
    content: @Composable RowScope.(contentColor: Color) -> Unit,
) {
    val source = interactionSource ?: remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val contentColor = NuphosButtonDefaults.contentColor(enabled)
    Row(
        modifier = modifier
            .scale(NuphosButtonDefaults.scaleFor(pressed, enabled))
            .clip(NuphosTheme.shapes.button)
            .background(NuphosButtonDefaults.containerColor(enabled))
            .clickable(
                interactionSource = source,
                indication = null,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .defaultMinSize(minHeight = NuphosButtonDefaults.MinHeight)
            .padding(contentPadding),
        horizontalArrangement = Arrangement.spacedBy(NuphosButtonDefaults.IconSpacing, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        content(contentColor)
    }
}

/** A [NuphosButton] with a text label, and [icon] before it when given. */
@Composable
fun NuphosButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
    icon: (@Composable (tint: Color) -> Unit)? = null,
) {
    NuphosButton(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        interactionSource = interactionSource,
    ) { contentColor ->
        icon?.invoke(contentColor)
        BasicText(
            text = text,
            style = NuphosButtonDefaults.TextStyle.copy(color = contentColor, textAlign = TextAlign.Center),
        )
    }
}

/**
 * The secondary button: a sunken rounded rectangle with a primary label, for an action beside or
 * instead of the main one, as iOS's plain form button. Pressed and disabled as [NuphosButton].
 */
@Composable
fun NuphosSecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Row(
        modifier = modifier
            .scale(NuphosButtonDefaults.scaleFor(pressed, enabled))
            .clip(NuphosTheme.shapes.button)
            .background(NuphosTheme.colors.sunken)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .defaultMinSize(minHeight = NuphosButtonDefaults.MinHeight)
            .padding(NuphosButtonDefaults.ContentPadding),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(
            text = text,
            style = NuphosButtonDefaults.TextStyle.copy(
                color = if (enabled) NuphosTheme.colors.textPrimary else NuphosTheme.colors.textTertiary,
                textAlign = TextAlign.Center,
            ),
        )
    }
}

/** A text-only action under a button, in the link colour. */
@Composable
fun NuphosLinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Box(
        modifier.heightIn(min = 48.dp)
            .clickable(remember { MutableInteractionSource() }, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) { BasicText(text, style = NuphosTheme.type.bodyLarge.copy(color = NuphosTheme.colors.textLink)) }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosButtonPreview() {
    NuphosTheme(darkTheme = false) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosButton(text = "Continue", onClick = {}, modifier = Modifier.defaultMinSize(minWidth = 280.dp))
            NuphosButton(text = "Continue", onClick = {}, enabled = false, modifier = Modifier.defaultMinSize(minWidth = 280.dp))
            NuphosSecondaryButton(text = "Sign In Again", onClick = {}, modifier = Modifier.defaultMinSize(minWidth = 280.dp))
            NuphosButton(
                text = "Continue with Google",
                onClick = {},
                modifier = Modifier.defaultMinSize(minWidth = 280.dp),
                icon = { tint -> PreviewIcon(tint) },
            )
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosButtonDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosButton(text = "Continue", onClick = {}, modifier = Modifier.defaultMinSize(minWidth = 280.dp))
            NuphosButton(text = "Continue", onClick = {}, enabled = false, modifier = Modifier.defaultMinSize(minWidth = 280.dp))
        }
    }
}

@Composable
private fun PreviewIcon(tint: Color) {
    Image(painterResource(R.drawable.login_apple), contentDescription = null, modifier = Modifier.size(20.dp), colorFilter = ColorFilter.tint(tint))
}
