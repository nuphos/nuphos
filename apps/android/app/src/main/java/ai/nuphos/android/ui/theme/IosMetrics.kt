package ai.nuphos.android.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** iOS `Theme.Radius`, for the pages laid out as iOS lays them out. */
object NuphosRadius {
    val button = RoundedCornerShape(10.dp)
    /** `Theme.Radius.card`, for a card drawn a row at a time. */
    val cardCorner = 14.dp
    val card = RoundedCornerShape(cardCorner)
}

/**
 * The iOS text styles these pages use, at the default Dynamic Type size, so a page that mirrors
 * iOS reads the same sizes instead of the nearest Material role.
 */
object IosText {
    /** `.title2` bold: 22 bold, a `ContentUnavailableView`'s title. */
    val title2Bold = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold)
    /** `.body`: 17. */
    val body = TextStyle(fontSize = 17.sp, lineHeight = 22.sp)
    /** `.headline`: 17 semibold. */
    val headline = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
    /** `.callout` (`Theme.Text.body`): 16. */
    val callout = TextStyle(fontSize = 16.sp, lineHeight = 21.sp)
    /** `.subheadline`: 15. */
    val subheadline = TextStyle(fontSize = 15.sp, lineHeight = 20.sp)
    /** `.footnote`: 13. */
    val footnote = TextStyle(fontSize = 13.sp, lineHeight = 18.sp)
    /** `.caption`: 12. */
    val caption = TextStyle(fontSize = 12.sp, lineHeight = 16.sp)
    /** `.caption2` (`Theme.Text.micro`): 11. */
    val caption2 = TextStyle(fontSize = 11.sp, lineHeight = 13.sp)
    /** `Theme.Text.mono(.caption2)` with `.monospacedDigit()`: 11, monospaced. */
    val caption2Mono = TextStyle(fontSize = 11.sp, lineHeight = 13.sp, fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace)
}

/** iOS `Theme` colours the Material scheme has no role for, in the theme's light or dark value. */
object IosColor {
    private val dark @Composable @ReadOnlyComposable get() = MaterialTheme.colorScheme.background.luminance() < 0.5f
    /** `Theme.success`: a Bot that can reply now. */
    val success: Color @Composable @ReadOnlyComposable get() = if (dark) SuccessDark else SuccessLight
    /** `Theme.attention`: waiting, and leaving. */
    val attention: Color @Composable @ReadOnlyComposable get() = if (dark) AttentionDark else AttentionLight
    /** `Theme.link` (`brandText`): rows that add, and the Bot's add mark. */
    val link: Color @Composable @ReadOnlyComposable get() = if (dark) BrandTextDark else BrandTextLight
    /** UIKit `systemRed`: a destructive swipe. */
    val destructive: Color @Composable @ReadOnlyComposable get() = if (dark) Color(0xFFFF453A) else Color(0xFFFF3B30)
    /** UIKit `separator`: a list's and a `Divider`'s hairline. */
    val separator: Color @Composable @ReadOnlyComposable get() = if (dark) Color(0x99545458) else Color(0x4A3C3C43)
}
