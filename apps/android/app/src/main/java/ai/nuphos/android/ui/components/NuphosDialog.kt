package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/** The numbers [NuphosAlertDialog] is drawn from: iOS 26's alert, a rounded card with capsule buttons side by side. */
object NuphosDialogDefaults {
    val MaxWidth: Dp = 320.dp
    /** The least space between the alert and the screen's edge. */
    val ScreenMargin: Dp = 40.dp
    val CornerRadius: Dp = 28.dp
    val Padding: Dp = 22.dp
    /** The gap between the title and the message. */
    val TitleSpacing: Dp = 8.dp
    /** The gap between the message and the buttons. */
    val ButtonsSpacing: Dp = 20.dp
    val ButtonSpacing: Dp = 10.dp
    val ButtonHeight: Dp = 48.dp
    const val PressedScale = 0.97f
    const val DisabledAlpha = 0.4f
}

/**
 * An alert drawn like iOS's: a raised rounded card with [title] in headline, [text] in the secondary
 * ink, and [dismissButton] and [confirmButton] side by side at its foot. It keeps Material's
 * `AlertDialog` slots so a screen moves over by a rename; put [NuphosDialogButton]s in the button slots.
 */
@Composable
fun NuphosAlertDialog(
    onDismissRequest: () -> Unit,
    confirmButton: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    dismissButton: (@Composable () -> Unit)? = null,
    icon: (@Composable () -> Unit)? = null,
    title: (@Composable () -> Unit)? = null,
    text: (@Composable () -> Unit)? = null,
    properties: DialogProperties = DialogProperties(),
) {
    val colors = NuphosTheme.colors
    Dialog(
        onDismissRequest = onDismissRequest,
        properties = DialogProperties(
            dismissOnBackPress = properties.dismissOnBackPress,
            dismissOnClickOutside = properties.dismissOnClickOutside,
            usePlatformDefaultWidth = false,
        ),
    ) {
        Column(
            modifier
                .padding(horizontal = NuphosDialogDefaults.ScreenMargin)
                .widthIn(max = NuphosDialogDefaults.MaxWidth)
                .fillMaxWidth()
                .shadow(24.dp, RoundedCornerShape(NuphosDialogDefaults.CornerRadius))
                .background(colors.raised, RoundedCornerShape(NuphosDialogDefaults.CornerRadius))
                .padding(NuphosDialogDefaults.Padding),
        ) {
            if (icon != null) {
                Box(Modifier.fillMaxWidth().padding(bottom = NuphosDialogDefaults.TitleSpacing), contentAlignment = Alignment.Center) {
                    CompositionLocalProvider(LocalContentColor provides colors.textSecondary) { icon() }
                }
            }
            if (title != null) {
                CompositionLocalProvider(LocalContentColor provides colors.textPrimary, LocalTextStyle provides IosText.headline) { title() }
            }
            if (text != null) {
                if (title != null) Spacer(Modifier.height(NuphosDialogDefaults.TitleSpacing))
                CompositionLocalProvider(LocalContentColor provides colors.textSecondary, LocalTextStyle provides IosText.subheadline) { text() }
            }
            Spacer(Modifier.height(NuphosDialogDefaults.ButtonsSpacing))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(NuphosDialogDefaults.ButtonSpacing)) {
                if (dismissButton != null) Box(Modifier.weight(1f)) { dismissButton() }
                Box(Modifier.weight(1f)) { confirmButton() }
            }
        }
    }
}

/**
 * A button for [NuphosAlertDialog]: a full-width sunken capsule with a medium label in the primary
 * ink, or the danger ink when [destructive], as iOS's `.destructive` role. It takes the same arguments
 * as Material's `TextButton`; a label that sets its own color keeps it. It shrinks a little while
 * pressed and has no ripple.
 */
@Composable
fun NuphosDialogButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    destructive: Boolean = false,
    content: @Composable RowScope.() -> Unit,
) {
    val colors = NuphosTheme.colors
    val ink = if (destructive) colors.danger else colors.textPrimary
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Row(
        modifier
            .fillMaxWidth()
            .scale(if (pressed && enabled) NuphosDialogDefaults.PressedScale else 1f)
            .clip(CircleShape)
            .background(colors.sunken)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = NuphosDialogDefaults.ButtonHeight)
            .padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(
            LocalContentColor provides if (enabled) ink else ink.copy(alpha = NuphosDialogDefaults.DisabledAlpha),
            LocalTextStyle provides IosText.body.copy(fontWeight = FontWeight.Medium, textAlign = TextAlign.Center),
        ) { content() }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosAlertDialogPreview() {
    NuphosTheme(darkTheme = false) {
        NuphosAlertDialog(
            onDismissRequest = {},
            title = { Text("Archive this Bot?") },
            text = { Text("Its chats stay, and you can restore it later.") },
            dismissButton = { NuphosDialogButton(onClick = {}) { Text("Cancel") } },
            confirmButton = { NuphosDialogButton(onClick = {}, destructive = true) { Text("Archive") } },
        )
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosAlertDialogDarkPreview() {
    NuphosTheme(darkTheme = true) {
        NuphosAlertDialog(
            onDismissRequest = {},
            title = { Text("Couldn't send") },
            text = { Text("Check your connection and try again.") },
            confirmButton = { NuphosDialogButton(onClick = {}) { Text("OK") } },
        )
    }
}
