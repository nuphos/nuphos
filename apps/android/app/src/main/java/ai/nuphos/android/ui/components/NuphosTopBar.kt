package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
}

/**
 * A page's header as iOS draws an inline navigation bar: a back button at the start, a centred
 * title, and [actions] at the end. It sits below the status bar (it pads for the system's status
 * bar inset itself, so draw it edge to edge), on [background] so content scrolling under it stays
 * hidden.
 *
 * The back button is a [NuphosIconButton] and is only drawn when [onBack] is given;
 * [backContentDescription] is then what a screen reader says. [actions] is a row slot for more
 * [NuphosIconButton]s. The title stays centred with the width of the wider side, and an 8 gap, kept free on both
 * ends, so with one button each side it is 70 from the screen's edge, and it shrinks (never
 * overlaps a button) when there are more actions. It is a heading for a screen reader and is cut
 * off with an ellipsis when it is too long.
 */
@Composable
fun NuphosTopBar(
    title: String,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    backContentDescription: String = "",
    background: Color = NuphosTheme.colors.canvas,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Layout(
        modifier = modifier
            .fillMaxWidth()
            .background(background)
            .windowInsetsPadding(WindowInsets.statusBars)
            .heightIn(min = NuphosTopBarDefaults.Height)
            .padding(horizontal = NuphosTopBarDefaults.HorizontalPadding),
        content = {
            Box(Modifier.layoutId(StartSlot)) {
                if (onBack != null) {
                    NuphosIconButton(onClick = onBack, contentDescription = backContentDescription) { tint ->
                        Image(painterResource(R.drawable.login_chevron_left), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                    }
                }
            }
            Text(
                text = title,
                style = IosText.headline,
                color = NuphosTheme.colors.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.layoutId(TitleSlot).semantics { heading() },
            )
            Row(Modifier.layoutId(EndSlot), verticalAlignment = Alignment.CenterVertically, content = actions)
        },
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val start = measurables.first { it.layoutId == StartSlot }.measure(loose)
        val end = measurables.first { it.layoutId == EndSlot }.measure(loose)
        val titleMax = NuphosTopBarDefaults.titleMaxWidth(constraints.maxWidth, start.width, end.width, NuphosTopBarDefaults.TitleGap.roundToPx())
        val titlePlaceable = measurables.first { it.layoutId == TitleSlot }.measure(loose.copy(maxWidth = titleMax))
        val width = constraints.maxWidth
        val height = maxOf(constraints.minHeight, start.height, end.height, titlePlaceable.height)
        layout(width, height) {
            start.placeRelative(0, (height - start.height) / 2)
            end.placeRelative(width - end.width, (height - end.height) / 2)
            titlePlaceable.placeRelative((width - titlePlaceable.width) / 2, (height - titlePlaceable.height) / 2)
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
