package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

/** The numbers [NuphosPopover] is built from, taken from iOS `ComposerControls.settings` (#7494). */
object NuphosPopoverDefaults {
    /** iOS gives the composer's settings popover a fixed 300 width. */
    val Width: Dp = 300.dp
    /** A row's minimum height, the iOS tap target. */
    val RowHeight: Dp = 44.dp
    /** Room kept between the popover and the window's edges. */
    val EdgeInset: Dp = 16.dp
    /** The opacity of a row that cannot be used, as iOS dims it. */
    const val DisabledAlpha = 0.4f
}

/**
 * A popover as iOS draws one: a raised card next to its anchor, above it when there is no room
 * below. Place it in the same layout as the anchor; it opens while it is in the composition and
 * [onDismissRequest] runs on Back or a tap outside. Built on Compose foundation and [NuphosTheme]
 * only.
 */
@Composable
fun NuphosPopover(
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = NuphosPopoverDefaults.Width,
    content: @Composable ColumnScope.() -> Unit,
) {
    val position = rememberAnchoredPopupPosition(gap = 6.dp)
    val shape = NuphosTheme.shapes.card
    Popup(popupPositionProvider = position, onDismissRequest = onDismissRequest, properties = PopupProperties(focusable = true)) {
        Column(
            modifier
                .width(anchoredPopupWidth(width))
                .shadow(8.dp, shape)
                .clip(shape)
                .background(NuphosTheme.colors.raised, shape)
                .border(0.5.dp, NuphosTheme.colors.lineControl, shape)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 6.dp),
            content = content,
        )
    }
}

/**
 * Places a popup below its anchor, or above it when there is no room below, aligned to the anchor's
 * leading edge and kept [inset] from the window's edges. [gap] is the room left between the two.
 */
@Composable
fun rememberAnchoredPopupPosition(inset: Dp = NuphosPopoverDefaults.EdgeInset, gap: Dp = 0.dp): PopupPositionProvider {
    val insetPx = with(LocalDensity.current) { inset.roundToPx() }
    val gapPx = with(LocalDensity.current) { gap.roundToPx() }
    return remember(insetPx, gapPx) { object : PopupPositionProvider {
        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize,
            layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
            val x = (if (layoutDirection == LayoutDirection.Ltr) anchorBounds.left else anchorBounds.right - popupContentSize.width)
                .coerceIn(insetPx, (windowSize.width - popupContentSize.width - insetPx).coerceAtLeast(insetPx))
            val below = anchorBounds.bottom + gapPx
            val y = (if (below + popupContentSize.height <= windowSize.height - insetPx) below
                else anchorBounds.top - gapPx - popupContentSize.height)
                .coerceIn(insetPx, (windowSize.height - popupContentSize.height - insetPx).coerceAtLeast(insetPx))
            return IntOffset(x, y)
        }
    } }
}

/** [max], narrowed to fit the window with [NuphosPopoverDefaults.EdgeInset] on each side. */
@Composable
fun anchoredPopupWidth(max: Dp): Dp =
    minOf(max, (LocalConfiguration.current.screenWidthDp.dp - NuphosPopoverDefaults.EdgeInset * 2).coerceAtLeast(1.dp))

/**
 * A row of a [NuphosPopover] that opens something else: its title, its current value and a chevron,
 * with an optional [detail] line under them in [detailColor] (the tertiary text colour when unspecified).
 */
@Composable
fun NuphosPopoverRow(
    title: String,
    value: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentDescription: String? = null,
    detail: String? = null,
    detailColor: Color = Color.Unspecified,
) {
    val described = if (contentDescription == null) modifier else modifier.semantics { this.contentDescription = contentDescription }
    Column(described.clickable(enabled = enabled, role = Role.Button, onClick = onClick)) {
        PopoverRowLayout(title, enabled, Modifier) {
            PopoverValue(value)
            Icon(painterResource(R.drawable.chat_lucide_chevron_right), contentDescription = null,
                modifier = Modifier.size(12.dp), tint = NuphosTheme.colors.textTertiary)
        }
        if (detail != null) {
            Text(detail, style = IosText.caption, color = detailColor.takeOrElse { NuphosTheme.colors.textTertiary },
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp))
        }
    }
}

/**
 * A row of a [NuphosPopover] that picks one of [choices] in place, as an iOS menu picker does: a tap
 * opens a small popover of the choices with a check on [selected]. Each choice is a value and the
 * name shown for it.
 */
@Composable
fun NuphosPopoverPickerRow(
    title: String,
    choices: List<Pair<String, String>>,
    selected: String?,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    var open by remember { mutableStateOf(false) }
    Box {
        PopoverRowLayout(title, enabled, modifier.clickable(enabled = enabled, role = Role.DropdownList) { open = true }) {
            PopoverValue(choices.firstOrNull { it.first == selected }?.second ?: selected.orEmpty())
            Icon(painterResource(R.drawable.share_lucide_chevrons_up_down), contentDescription = null,
                modifier = Modifier.size(12.dp), tint = NuphosTheme.colors.textTertiary)
        }
        if (open) NuphosPopover(onDismissRequest = { open = false }, width = 220.dp) {
            choices.forEach { (value, name) ->
                val isSelected = value == selected
                Row(
                    Modifier
                        .heightIn(min = NuphosPopoverDefaults.RowHeight)
                        .clickable(role = Role.Button) { open = false; if (!isSelected) onSelect(value) }
                        .semantics { this.selected = isSelected }
                        .padding(horizontal = 16.dp)
                        .testTag("popover-choice-$value"),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(14.dp)) {
                        if (isSelected) Icon(painterResource(R.drawable.team_lucide_check), contentDescription = null,
                            modifier = Modifier.size(14.dp), tint = NuphosTheme.colors.textPrimary)
                    }
                    Text(name, style = IosText.subheadline, color = NuphosTheme.colors.textPrimary, maxLines = 1,
                        overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun PopoverRowLayout(title: String, enabled: Boolean, modifier: Modifier, trailing: @Composable RowScope.() -> Unit) {
    Row(
        modifier
            .heightIn(min = NuphosPopoverDefaults.RowHeight)
            .alpha(if (enabled) 1f else NuphosPopoverDefaults.DisabledAlpha)
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, style = IosText.subheadline, color = NuphosTheme.colors.textPrimary, maxLines = 1)
        Row(Modifier.weight(1f).padding(start = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalAlignment = Alignment.CenterVertically) { trailing() }
    }
}

@Composable
private fun RowScope.PopoverValue(value: String) {
    Text(value, style = IosText.subheadline, color = NuphosTheme.colors.textTertiary, maxLines = 1,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
}
