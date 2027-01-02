package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosRadius
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/**
 * A two-button alert that asks before an action, as iOS's `.alert`: a title, a message, and
 * Cancel beside the action, which is drawn in the destructive color when [destructive] and does
 * nothing until [confirmEnabled]. [content] goes under the message, such as what must be checked first.
 * Built on Compose foundation and [NuphosTheme] only; back and a tap outside cancel it.
 */
@Composable
fun NuphosAlert(
    title: String,
    message: String,
    confirmText: String,
    dismissText: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    destructive: Boolean = false,
    confirmModifier: Modifier = Modifier,
    confirmEnabled: Boolean = true,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    // Laid out above the keyboard, so the buttons stay on screen while something is typed in [content].
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.safeDrawingPadding()) {
            NuphosAlertCard(title, message, confirmText, dismissText, onConfirm, onDismiss, destructive, confirmModifier, confirmEnabled, content)
        }
    }
}

@Composable
private fun NuphosAlertCard(title: String, message: String, confirmText: String, dismissText: String,
    onConfirm: () -> Unit, onDismiss: () -> Unit, destructive: Boolean, confirmModifier: Modifier, confirmEnabled: Boolean = true,
    content: @Composable ColumnScope.() -> Unit = {}) {
    val colors = NuphosTheme.colors
    Column(Modifier.width(270.dp).clip(NuphosRadius.card).background(colors.raised)) {
        // It scrolls under the largest font sizes, so the buttons stay on screen.
        Column(Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            BasicText(title, style = IosText.headline.copy(color = colors.textPrimary, textAlign = TextAlign.Center))
            BasicText(message, style = IosText.footnote.copy(color = colors.textSecondary, textAlign = TextAlign.Center))
            content()
        }
        Box(Modifier.fillMaxWidth().height(0.5.dp).background(colors.lineControl))
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            AlertAction(dismissText, colors.textLink, FontWeight.Normal, onDismiss, Modifier.weight(1f), enabled = true)
            Box(Modifier.width(0.5.dp).fillMaxHeight().background(colors.lineControl))
            AlertAction(confirmText, if (destructive) colors.danger else colors.textLink, FontWeight.SemiBold, onConfirm,
                Modifier.weight(1f).then(confirmModifier), confirmEnabled)
        }
    }
}

/** An alert's button, which darkens while pressed as iOS's do, with no ripple. */
@Composable
private fun AlertAction(text: String, color: Color, weight: FontWeight, onClick: () -> Unit, modifier: Modifier, enabled: Boolean) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Box(modifier.heightIn(min = 44.dp).background(if (pressed) NuphosTheme.colors.sunken else Color.Transparent)
        .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
        .padding(horizontal = 8.dp, vertical = 11.dp),
        contentAlignment = Alignment.Center) {
        BasicText(text, style = IosText.body.copy(color = if (enabled) color else NuphosTheme.colors.textTertiary, fontWeight = weight, textAlign = TextAlign.Center))
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosAlertPreview() {
    NuphosTheme(darkTheme = false) {
        Box(Modifier.padding(20.dp)) {
            NuphosAlertCard("Sign in again?", "Codex in Mac mini is signed out first, and its conversations wait until you finish signing in.",
                "Sign In Again", "Cancel", {}, {}, destructive = true, confirmModifier = Modifier)
        }
    }
}
