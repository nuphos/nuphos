package ai.nuphos.android.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.ui.unit.dp

/**
 * Shared corner radii aligned with iOS `Theme.Radius` (`10pt` buttons, `14pt` cards).
 *
 * Prefer [androidx.compose.material3.MaterialTheme.shapes] in Compose components; use
 * [NuphosRadius] when a caller needs the raw `Dp` value (such as segmented list-row corners).
 */
object NuphosRadius {
    val buttonCorner = 10.dp
    val button = RoundedCornerShape(buttonCorner)
    /** `Theme.Radius.card`, for cards and grouped rows drawn a row at a time. */
    val cardCorner = 14.dp
    val card = RoundedCornerShape(cardCorner)
}

/**
 * Single corner-radius scale for [NuphosTheme], replacing the oversized 28dp/48dp Material 3
 * Expressive defaults so cards, buttons, and sheets match iOS `Theme.Radius`. Pill-shaped badges
 * and search fields should use [androidx.compose.foundation.shape.CircleShape] explicitly.
 */
val NuphosShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = NuphosRadius.button,
    medium = NuphosRadius.card,
    large = NuphosRadius.card,
    extraLarge = RoundedCornerShape(20.dp),
)
