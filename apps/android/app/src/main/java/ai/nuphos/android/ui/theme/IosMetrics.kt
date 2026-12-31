package ai.nuphos.android.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Exact iOS Dynamic Type sizes at the default category, paired with [NuphosTypography] (both share
 * tight `0.sp` tracking). Use [NuphosTheme.type] for standard Android screens and [IosText] where a
 * view mirrors an iOS layout point-for-point.
 */
object IosText {
    /** `.title2` bold: 22 bold, a `ContentUnavailableView`'s title. */
    val title2Bold = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.sp)
    /** `.body`: 17. */
    val body = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, letterSpacing = 0.sp)
    /** `.headline`: 17 semibold. */
    val headline = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp)
    /** `.callout` (`Theme.Text.body`): 16. */
    val callout = TextStyle(fontSize = 16.sp, lineHeight = 21.sp, letterSpacing = 0.sp)
    /** `.subheadline`: 15. */
    val subheadline = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, letterSpacing = 0.sp)
    /** `.footnote`: 13. */
    val footnote = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, letterSpacing = 0.sp)
    /** `.caption`: 12. */
    val caption = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, letterSpacing = 0.sp)
    /** `.caption2` (`Theme.Text.micro`): 11. */
    val caption2 = TextStyle(fontSize = 11.sp, lineHeight = 13.sp, letterSpacing = 0.sp)
    /** `Theme.Text.mono(.caption2)` with `.monospacedDigit()`: 11, monospaced. */
    val caption2Mono = TextStyle(fontSize = 11.sp, lineHeight = 13.sp, fontFamily = FontFamily.Monospace, letterSpacing = 0.sp)
}

/**
 * Colours from the iOS-parity API. [success], [attention], [link], [destructive], [separator], and
 * [raised] are older names for [NuphosTheme.colors] (`success`, `attention`, `textLink`, `danger`,
 * `lineControl`, `raised`) and read them, so new code reads [NuphosTheme.colors] directly. [outline]
 * and [chartSeries] have no token there and are only available here.
 */
object IosColor {
    private val dark @Composable @ReadOnlyComposable get() = MaterialTheme.colorScheme.background.luminance() < 0.5f
    /** `Theme.success`: a Bot that can reply now. */
    val success: Color @Composable @ReadOnlyComposable get() = NuphosTheme.colors.success
    /** `Theme.attention`: waiting, and leaving. */
    val attention: Color @Composable @ReadOnlyComposable get() = NuphosTheme.colors.attention
    /** `Theme.link` (`brandText`): rows that add, and the Bot's add mark. */
    val link: Color @Composable @ReadOnlyComposable get() = NuphosTheme.colors.textLink
    /** Shared danger/destructive red (`status.danger` in `packages/design-tokens`). */
    val destructive: Color @Composable @ReadOnlyComposable get() = NuphosTheme.colors.danger
    /** Subtle warm hairline divider matching `Theme.hairline` / `line.control`. */
    val separator: Color @Composable @ReadOnlyComposable get() = NuphosTheme.colors.lineControl
    /** `Theme.outline` (`heading.opacity(0.12)`): card and badge outlines. */
    val outline: Color @Composable @ReadOnlyComposable get() = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)
    /** `Theme.raised` (`surface.raised`): cards lifted off the chat canvas. */
    val raised: Color @Composable @ReadOnlyComposable get() = NuphosTheme.colors.raised
    /** Swift Charts default categorical palette on iOS (light / dark system hues). */
    val chartSeries: List<Color> @Composable @ReadOnlyComposable get() = if (dark) ChartSeriesDark else ChartSeriesLight
}

internal val ChartSeriesLight = listOf(
    Color(0xFF007AFF), // iOS systemBlue
    Color(0xFF34C759), // iOS systemGreen
    Color(0xFFFF9500), // iOS systemOrange
    Color(0xFFAF52DE), // iOS systemPurple
    Color(0xFFFF2D55), // iOS systemPink
    Color(0xFF30B0C7), // iOS systemTeal
)

internal val ChartSeriesDark = listOf(
    Color(0xFF0A84FF), // iOS systemBlue (dark)
    Color(0xFF30D158), // iOS systemGreen (dark)
    Color(0xFFFF9F0A), // iOS systemOrange (dark)
    Color(0xFFBF5AF2), // iOS systemPurple (dark)
    Color(0xFFFF375F), // iOS systemPink (dark)
    Color(0xFF40C8E0), // iOS systemTeal (dark)
)
