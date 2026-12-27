package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosSwitch] is drawn from: iOS 26's `UISwitch`, tinted with `Theme.heading` as iOS does. */
object NuphosSwitchDefaults {
    val TrackWidth: Dp = 64.dp
    val TrackHeight: Dp = 28.dp
    val ThumbWidth: Dp = 38.dp
    val ThumbHeight: Dp = 24.dp
    /** The gap between the thumb and the track's edge. */
    val ThumbInset: Dp = 2.dp
    /** What a disabled switch fades to, as iOS dims a disabled control. */
    const val DisabledAlpha = 0.5f

    /** iOS's `systemFill` for the off track: gray at 16% in light mode and 32% in dark mode. */
    fun offTrackColor(dark: Boolean): Color = Color(0xFF787880).copy(alpha = if (dark) 0.32f else 0.16f)

    /** Where the thumb sits: at the start when off, at the end when on. */
    fun thumbOffset(checked: Boolean): Dp = if (checked) TrackWidth - ThumbWidth - ThumbInset else ThumbInset
}

/**
 * An on/off switch drawn like iOS's `Toggle`: an ink track with a light thumb when on, a gray track
 * with a white thumb when off. In dark mode the on track is the light ink, so its thumb turns dark to
 * stay visible. With [onCheckedChange] null the switch only shows the state, for a row that toggles
 * as a whole, as Material's `Switch` does.
 */
@Composable
fun NuphosSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = NuphosTheme.colors
    val dark = LocalDarkTheme.current
    val track by animateColorAsState(
        if (checked) colors.actionPrimary else NuphosSwitchDefaults.offTrackColor(dark),
        tween(NuphosMotion.CONTENT, easing = NuphosMotion.easeOut), label = "switch-track",
    )
    val thumb by animateColorAsState(
        if (checked && dark) colors.textInverse else Color.White,
        tween(NuphosMotion.CONTENT, easing = NuphosMotion.easeOut), label = "switch-thumb",
    )
    val offset by animateDpAsState(NuphosSwitchDefaults.thumbOffset(checked), tween(NuphosMotion.CONTENT, easing = NuphosMotion.easeOut), label = "switch-offset")
    val toggle = if (onCheckedChange != null) {
        Modifier.toggleable(value = checked, enabled = enabled, role = Role.Switch, indication = null,
            interactionSource = null, onValueChange = onCheckedChange)
    } else Modifier
    Box(
        modifier
            .then(toggle)
            .alpha(if (enabled) 1f else NuphosSwitchDefaults.DisabledAlpha)
            .size(NuphosSwitchDefaults.TrackWidth, NuphosSwitchDefaults.TrackHeight)
            .clip(CircleShape)
            .background(track),
        contentAlignment = Alignment.CenterStart,
    ) {
        Box(
            Modifier
                .offset(x = offset)
                .size(NuphosSwitchDefaults.ThumbWidth, NuphosSwitchDefaults.ThumbHeight)
                .shadow(2.dp, CircleShape)
                .background(thumb, CircleShape),
        )
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosSwitchPreview() {
    NuphosTheme(darkTheme = false) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosSwitch(checked = true, onCheckedChange = {})
            NuphosSwitch(checked = false, onCheckedChange = {})
            NuphosSwitch(checked = true, onCheckedChange = {}, enabled = false)
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosSwitchDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosSwitch(checked = true, onCheckedChange = {})
            NuphosSwitch(checked = false, onCheckedChange = {})
        }
    }
}
