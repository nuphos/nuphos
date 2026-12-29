package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosTopBar] is built from, taken from iOS's inline navigation bar. */
object NuphosTopBarDefaults {
    /**
     * The bar's height under the status bar: a [NuphosIconButton]'s 48 tap area with 4 above and
     * below, so a bar with and without buttons is the same height.
     */
    val Height: Dp = 56.dp

    /**
     * The space between the screen's edge and the bar's buttons. A button's circle is 2 inside its
     * tap area, so this puts the circle at `Theme.Space.large` (16) from the edge, as on iOS.
     */
    val HorizontalPadding: Dp =
        16.dp - (NuphosIconButtonDefaults.TouchTarget - NuphosIconButtonDefaults.Size) / 2

    /** The air between the title and the nearest button's tap area, so the title never sits against a button's circle. */
    val TitleGap: Dp = 8.dp

    /**
     * The width the title may take: the bar's width less twice the wider of the two sides plus
     * [gap] (no gap when neither side has a button), so the title stays centred and never runs
     * under a button, however many actions there are.
     */
    fun titleMaxWidth(barWidth: Int, startWidth: Int, endWidth: Int, gap: Int): Int {
        val side = maxOf(startWidth, endWidth)
        return (barWidth - 2 * (if (side > 0) side + gap else 0)).coerceAtLeast(0)
    }

    /** The width an uncentred title may take: what is left between the two sides, with [gap] kept free next to each side that has a button. */
    fun titleMaxWidthBetween(barWidth: Int, startWidth: Int, endWidth: Int, gap: Int): Int =
        (barWidth - startWidth - endWidth - (if (startWidth > 0) gap else 0) - (if (endWidth > 0) gap else 0)).coerceAtLeast(0)
}

/**
 * A page's header as iOS draws an inline navigation bar: a back button at the start, a centred
 * title, and [actions] at the end. It sits below the status bar (it pads for the system's status
 * bar inset itself, so draw it edge to edge), on [background] so content scrolling under it stays
 * hidden.
 *
 * The buttons are circles, because iOS 26 draws a navigation bar's items as glass circles (see
 * [NuphosIconButton] for where each number comes from). The back button is a [NuphosBackButton]
 * and is only drawn when [onBack] is given; [backContentDescription] is then what a screen reader
 * says. [actions] is a row slot for more [NuphosIconButton]s. The title stays centred with the
 * width of the wider side, and an 8 gap, kept free on both ends, so with one button each side it
 * is 70 from the screen's edge, and it shrinks (never overlaps a button) when there are more
 * actions. It is a heading for a screen reader and is cut off with an ellipsis when it is too long.
 * With [onTitleClick] the title can be tapped, without a highlight, as iOS's status bar takes a page
 * back to its top; without it the title does nothing. [onTitleClickLabel] is what a screen reader says
 * the tap does.
 */
@Composable
fun NuphosTopBar(
    title: String,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    backContentDescription: String = "",
    background: Color = NuphosTheme.colors.canvas,
    windowInsets: WindowInsets = WindowInsets.statusBars,
    backdrop: NuphosBackdropState? = null,
    onTitleClick: (() -> Unit)? = null,
    onTitleClickLabel: String? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    NuphosTopBar(
        modifier = modifier,
        background = background,
        windowInsets = windowInsets,
        backdrop = backdrop,
        navigation = { if (onBack != null) NuphosBackButton(onClick = onBack, contentDescription = backContentDescription) },
        actions = actions,
    ) {
        Text(
            text = title,
            style = IosText.headline,
            color = NuphosTheme.colors.textPrimary,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.semantics { heading() }
                .then(if (onTitleClick != null) Modifier.clickable(interactionSource = null, indication = null, onClickLabel = onTitleClickLabel, onClick = onTitleClick) else Modifier),
        )
    }
}

/**
 * The same bar for a title that is more than a string (an avatar and two lines, a capsule), and for a
 * [navigation] button that is not a back chevron (a sheet's [NuphosCloseButton]). [title] is measured
 * in the width the bar leaves it, and gives its own heading semantics.
 *
 * With [centerTitle] the title stays in the middle of the bar, as an iOS `.principal` item, and
 * keeps clear of the wider side. Without it the title starts where [navigation] ends, plus
 * [NuphosTopBarDefaults.TitleGap], and runs up to [actions], so a long title keeps the room that
 * centring would take. [windowInsets] is what the bar pads for: a sheet that is already below the
 * status bar passes `WindowInsets(0)`.
 */
@Composable
fun NuphosTopBar(
    modifier: Modifier = Modifier,
    background: Color = NuphosTheme.colors.canvas,
    windowInsets: WindowInsets = WindowInsets.statusBars,
    backdrop: NuphosBackdropState? = null,
    centerTitle: Boolean = true,
    navigation: @Composable () -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {},
    title: @Composable () -> Unit,
) {
    Layout(
        modifier = modifier
            .fillMaxWidth()
            // With a [backdrop] the bar is translucent: the content scrolling under it is blurred and fades out
            // towards the status bar, as iOS's scroll edge effect.
            .then(if (backdrop != null) Modifier.nuphosBackdropEdgeFade(backdrop, background, NuphosFadeEdge.Top) else Modifier.background(background))
            .windowInsetsPadding(windowInsets)
            .heightIn(min = NuphosTopBarDefaults.Height)
            .padding(horizontal = NuphosTopBarDefaults.HorizontalPadding),
        content = {
            Box(Modifier.layoutId(StartSlot)) { navigation() }
            Box(Modifier.layoutId(TitleSlot)) { title() }
            Row(Modifier.layoutId(EndSlot), verticalAlignment = Alignment.CenterVertically, content = actions)
        },
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val start = measurables.first { it.layoutId == StartSlot }.measure(loose)
        val end = measurables.first { it.layoutId == EndSlot }.measure(loose)
        val gap = NuphosTopBarDefaults.TitleGap.roundToPx()
        val titleMax = if (centerTitle) {
            NuphosTopBarDefaults.titleMaxWidth(constraints.maxWidth, start.width, end.width, gap)
        } else {
            NuphosTopBarDefaults.titleMaxWidthBetween(constraints.maxWidth, start.width, end.width, gap)
        }
        val titlePlaceable = measurables.first { it.layoutId == TitleSlot }.measure(loose.copy(maxWidth = titleMax))
        val width = constraints.maxWidth
        val height = maxOf(constraints.minHeight, start.height, end.height, titlePlaceable.height)
        layout(width, height) {
            start.placeRelative(0, (height - start.height) / 2)
            end.placeRelative(width - end.width, (height - end.height) / 2)
            val titleX = if (centerTitle) (width - titlePlaceable.width) / 2 else start.width + (if (start.width > 0) gap else 0)
            titlePlaceable.placeRelative(titleX, (height - titlePlaceable.height) / 2)
        }
    }
}

private const val StartSlot = "start"
private const val TitleSlot = "title"
private const val EndSlot = "end"

@Composable
private fun PreviewBars() {
    NuphosTopBar(title = "Plan #12", onBack = {}, backContentDescription = "Back") {
        NuphosIconButton(onClick = {}, contentDescription = "More") { tint ->
            Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosTopBarPreview() {
    NuphosTheme(darkTheme = false) { PreviewBars() }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosTopBarDarkPreview() {
    NuphosTheme(darkTheme = true) { PreviewBars() }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosTopBarLongTitlePreview() {
    NuphosTheme(darkTheme = false) {
        NuphosTopBar(title = "A very long plan title that has to be cut off before it reaches a button", onBack = {}, backContentDescription = "Back") {
            NuphosIconButton(onClick = {}, contentDescription = "More") { tint ->
                Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
            }
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosTopBarNoBackPreview() {
    NuphosTheme(darkTheme = false) { NuphosTopBar(title = "Settings") }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosTopBarTwoActionsPreview() {
    NuphosTheme(darkTheme = false) {
        NuphosTopBar(title = "A plan with two actions and a long title", onBack = {}, backContentDescription = "Back") {
            repeat(2) {
                NuphosIconButton(onClick = {}, contentDescription = "Action $it") { tint ->
                    Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                }
            }
        }
    }
}
