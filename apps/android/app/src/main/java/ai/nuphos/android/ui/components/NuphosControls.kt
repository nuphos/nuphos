package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/*
 * iOS's controls for the places that used Material's: the same metrics and parameters, so a layout
 * keeps its size, with no ripple. A press dims a plain control and shrinks a filled one.
 */

/** SwiftUI's plain button: the label in the ink (or [colors]' content color), with no container. */
@Composable
internal fun NuphosTextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = CircleShape,
    colors: ButtonColors? = null,
    contentPadding: PaddingValues = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
    content: @Composable RowScope.() -> Unit,
) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    // The Material scheme's ink, so a screen that overrides the scheme (the dark desktop) is followed.
    val ink = colors?.contentColor ?: MaterialTheme.colorScheme.onSurface
    Control(
        onClick, modifier.alpha(if (pressed) 0.5f else 1f), enabled, source, shape, Color.Transparent,
        if (enabled) ink else ink.copy(alpha = 0.38f), IosText.body, contentPadding, content,
    )
}

/** iOS's prominent button: an ink capsule with an inverse label, unless [colors] says otherwise. */
@Composable
internal fun NuphosFilledButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = CircleShape,
    colors: ButtonColors? = null,
    contentPadding: PaddingValues = PaddingValues(horizontal = 24.dp, vertical = 8.dp),
    border: BorderStroke? = null,
    content: @Composable RowScope.() -> Unit,
) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val theme = NuphosTheme.colors
    val container = if (enabled) colors?.containerColor ?: MaterialTheme.colorScheme.onSurface else colors?.disabledContainerColor ?: theme.sunken
    val ink = if (enabled) colors?.contentColor ?: MaterialTheme.colorScheme.surface else colors?.disabledContentColor ?: theme.textTertiary
    Control(
        onClick, modifier.scale(NuphosButtonDefaults.scaleFor(pressed, enabled))
            .then(if (border != null) Modifier.minimumInteractiveComponentSize().border(border, shape) else Modifier), enabled, source, shape, container, ink,
        IosText.callout.copy(fontWeight = FontWeight.Medium), contentPadding, content,
    )
}

@Composable
private fun Control(
    onClick: () -> Unit,
    modifier: Modifier,
    enabled: Boolean,
    source: MutableInteractionSource,
    shape: Shape,
    container: Color,
    ink: Color,
    style: TextStyle,
    contentPadding: PaddingValues,
    content: @Composable RowScope.() -> Unit,
) = CompositionLocalProvider(LocalContentColor provides ink, LocalTextStyle provides style.copy(color = ink)) {
    Row(
        modifier.minimumInteractiveComponentSize().defaultMinSize(minWidth = 58.dp, minHeight = 40.dp)
            .clip(shape).background(container)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(contentPadding),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** A bare icon that can be tapped, as a SwiftUI toolbar or field glyph. */
@Composable
internal fun NuphosTapIcon(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, tint: Color = Color.Unspecified, content: @Composable () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val ink = tint.takeOrElse { LocalContentColor.current }
    Box(
        modifier.minimumInteractiveComponentSize().size(40.dp).alpha(if (pressed) 0.5f else 1f).clip(CircleShape)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides if (enabled) ink else ink.copy(alpha = 0.38f), content = content)
    }
}

/** A filter capsule: filled with the ink once chosen, as iOS's category chips. */
@Composable
internal fun NuphosChip(selected: Boolean, onClick: () -> Unit, label: @Composable () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val theme = NuphosTheme.colors
    val ink = if (selected) theme.textInverse else theme.textPrimary
    Box(
        modifier.minimumInteractiveComponentSize().defaultMinSize(minHeight = 34.dp).clip(CircleShape)
            .background(if (selected) theme.actionPrimary else theme.sunken)
            .selectable(selected = selected, interactionSource = null, indication = null, enabled = enabled, role = Role.Tab, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(
            LocalContentColor provides ink, LocalTextStyle provides IosText.subheadline.copy(color = ink), content = label,
        )
    }
}

/** Work of unknown length: SwiftUI's `ProgressView`, a spinner in the middle of the row. */
@Composable
internal fun NuphosLoading(modifier: Modifier = Modifier) {
    Box(modifier.padding(vertical = 4.dp), contentAlignment = Alignment.Center) { NuphosSpinner() }
}

/** Work that reports how far it is: SwiftUI's linear `ProgressView`. */
@Composable
internal fun NuphosProgressBar(progress: () -> Float, modifier: Modifier = Modifier) {
    val done = progress().coerceIn(0f, 1f)
    val theme = NuphosTheme.colors
    Box(
        modifier.height(4.dp).clip(CircleShape).background(theme.sunken)
            .semantics { progressBarRangeInfo = ProgressBarRangeInfo(done, 0f..1f) },
    ) {
        Box(Modifier.fillMaxWidth(done).fillMaxHeight().background(theme.actionPrimary))
    }
}

/** A round filled button holding one glyph: send, stop and the recording bar's discs. */
@Composable
internal fun NuphosDisc(
    onClick: () -> Unit,
    container: Color,
    ink: Color,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = CircleShape,
    content: @Composable () -> Unit,
) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Box(
        modifier.alpha(if (pressed) 0.6f else 1f).clip(shape).background(container)
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides ink, content = content)
    }
}
