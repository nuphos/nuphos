package ai.nuphos.android.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * [NuphosTheme]'s own color tokens, named after `packages/design-tokens/src/tokens.mjs`
 * (`surface.canvas` is [canvas], `text.secondary` is [textSecondary], and so on). They hold the same
 * values [NuphosTheme] installs in `MaterialTheme.colorScheme`.
 */
@Immutable
class NuphosColors(
    val canvas: Color,
    val sheet: Color,
    val raised: Color,
    val sunken: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textTertiary: Color,
    val textInverse: Color,
    val textLink: Color,
    val lineControl: Color,
    val actionPrimary: Color,
    val success: Color,
    val warning: Color,
    val danger: Color,
    val attention: Color,
)

internal val NuphosLightColors = NuphosColors(
    canvas = CanvasLight,
    sheet = SurfaceLight,
    raised = RaisedLight,
    sunken = BubbleLight,
    textPrimary = BrandLight,
    textSecondary = BodyLight,
    textTertiary = MutedLight,
    textInverse = InverseInkLight,
    textLink = BrandTextLight,
    lineControl = LineControlLight,
    actionPrimary = BrandLight,
    success = SuccessLight,
    warning = WarningLight,
    danger = DangerLight,
    attention = AttentionLight,
)

internal val NuphosDarkColors = NuphosColors(
    canvas = CanvasDark,
    sheet = SurfaceDark,
    raised = RaisedDark,
    sunken = BubbleDark,
    textPrimary = BrandDark,
    textSecondary = BodyDark,
    textTertiary = MutedDark,
    textInverse = InverseInkDark,
    textLink = BrandTextDark,
    lineControl = LineControlDark,
    actionPrimary = BrandDark,
    success = SuccessDark,
    warning = WarningDark,
    danger = DangerDark,
    attention = AttentionDark,
)

/**
 * [NuphosTheme]'s own corner shapes, the same scale [NuphosTheme] installs in `MaterialTheme.shapes`
 * ([compact] is `extraSmall`, [button] is `small`, [card] is `medium` and `large`, [large] is
 * `extraLarge`). Pill shapes are [androidx.compose.foundation.shape.CircleShape], used explicitly.
 */
@Immutable
class NuphosShapeSet(
    val compact: Shape,
    val button: Shape,
    val card: Shape,
    val large: Shape,
)

internal val NuphosShapeTokens = NuphosShapeSet(
    compact = NuphosShapes.extraSmall,
    button = NuphosRadius.button,
    card = NuphosRadius.card,
    large = NuphosShapes.extraLarge,
)

/**
 * [NuphosTheme]'s own type scale. It keeps the role names of the scale [NuphosTheme] installs in
 * `MaterialTheme.typography`, with the same styles, so moving a screen over is a rename.
 */
@Immutable
class NuphosTypeScale(
    val displayLarge: TextStyle,
    val displayMedium: TextStyle,
    val displaySmall: TextStyle,
    val headlineLarge: TextStyle,
    val headlineMedium: TextStyle,
    val headlineSmall: TextStyle,
    val titleLarge: TextStyle,
    val titleMedium: TextStyle,
    val titleSmall: TextStyle,
    val bodyLarge: TextStyle,
    val bodyMedium: TextStyle,
    val bodySmall: TextStyle,
    val labelLarge: TextStyle,
    val labelMedium: TextStyle,
    val labelSmall: TextStyle,
)

internal val NuphosTypeTokens = NuphosTypeScale(
    displayLarge = NuphosTypography.displayLarge,
    displayMedium = NuphosTypography.displayMedium,
    displaySmall = NuphosTypography.displaySmall,
    headlineLarge = NuphosTypography.headlineLarge,
    headlineMedium = NuphosTypography.headlineMedium,
    headlineSmall = NuphosTypography.headlineSmall,
    titleLarge = NuphosTypography.titleLarge,
    titleMedium = NuphosTypography.titleMedium,
    titleSmall = NuphosTypography.titleSmall,
    bodyLarge = NuphosTypography.bodyLarge,
    bodyMedium = NuphosTypography.bodyMedium,
    bodySmall = NuphosTypography.bodySmall,
    labelLarge = NuphosTypography.labelLarge,
    labelMedium = NuphosTypography.labelMedium,
    labelSmall = NuphosTypography.labelSmall,
)

/**
 * [NuphosTheme]'s spacing scale: the gaps and margins iOS draws with `Theme.Space`
 * (`apps/ios/Shared/Theme.swift`), at the same sizes. Read it as [NuphosTheme.spacing].
 */
@Immutable
class NuphosSpacing(
    /** `Theme.Space.small`: the gap between a label and its control, or between icons. */
    val small: Dp,
    /** `Theme.Space.medium`: the gap between cards or rows in a list. */
    val medium: Dp,
    /** `Theme.Space.large`: the padding inside a card, and the margin of a toolbar. */
    val large: Dp,
    /** `Theme.Space.page`: the margin between a page's content and the screen's edge. */
    val page: Dp,
)

internal val NuphosSpacingTokens = NuphosSpacing(small = 8.dp, medium = 12.dp, large = 16.dp, page = 20.dp)

internal val LocalNuphosColors = staticCompositionLocalOf { NuphosLightColors }
internal val LocalNuphosShapes = staticCompositionLocalOf { NuphosShapeTokens }
internal val LocalNuphosType = staticCompositionLocalOf { NuphosTypeTokens }
internal val LocalNuphosSpacing = staticCompositionLocalOf { NuphosSpacingTokens }
