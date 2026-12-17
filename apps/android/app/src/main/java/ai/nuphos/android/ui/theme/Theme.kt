package ai.nuphos.android.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

val LocalChatCanvas = staticCompositionLocalOf { ChatCanvasLight }
/** iOS `Theme.attention`: what waits on the reader, as a Bot's Task that needs input. */
val LocalAttention = staticCompositionLocalOf { AttentionLight }

val LocalAvatarForeground = staticCompositionLocalOf { Color.White }
/** iOS `Theme.muted`: secondary words and marks, a step softer than `Theme.body` (the scheme's secondary). */
val LocalMuted = staticCompositionLocalOf { MutedLight }
val LocalAvatarGradient = staticCompositionLocalOf { AvatarGradientLight }
/** Whether `NuphosTheme` is dark, for the few colours that differ by theme without a scheme role. */
val LocalDarkTheme = staticCompositionLocalOf { false }

internal val LightScheme = lightColorScheme(
    primary = BrandLight,
    onPrimary = InverseInkLight,
    primaryContainer = BubbleLight,
    onPrimaryContainer = BrandLight,
    secondary = BodyLight,
    onSecondary = InverseInkLight,
    secondaryContainer = BubbleLight,
    onSecondaryContainer = BrandLight,
    tertiary = WarningLight,
    onTertiary = InverseInkLight,
    tertiaryContainer = Color(0xFFFCE8D5),
    onTertiaryContainer = Color(0xFF4D2002),
    error = DangerLight,
    onError = InverseInkLight,
    errorContainer = Color(0xFFFDE8E6),
    onErrorContainer = Color(0xFF690E0E),
    background = CanvasLight,
    onBackground = BrandLight,
    surface = SurfaceLight,
    onSurface = BrandLight,
    surfaceVariant = BubbleLight,
    onSurfaceVariant = BodyLight,
    outline = MutedLight,
    outlineVariant = LineControlLight,
    // Warm neutral surface ladder aligned with `packages/design-tokens` and iOS `Theme`.
    surfaceContainerLowest = RaisedLight,
    surfaceContainerLow = SurfaceLight,
    surfaceContainer = Color(0xFFF2F0EC),
    surfaceContainerHigh = BubbleLight,
    surfaceContainerHighest = Color(0xFFE5E2DD),
    inverseSurface = SurfaceDark,
    inverseOnSurface = BrandDark,
    inversePrimary = BrandDark,
)

internal val DarkScheme = darkColorScheme(
    primary = BrandDark,
    // iOS uses a light ink accent in dark appearance; filled controls need dark labels.
    onPrimary = InverseInkDark,
    primaryContainer = BubbleDark,
    onPrimaryContainer = BrandDark,
    secondary = BodyDark,
    onSecondary = InverseInkDark,
    secondaryContainer = BubbleDark,
    onSecondaryContainer = BrandDark,
    tertiary = WarningDark,
    onTertiary = InverseInkDark,
    tertiaryContainer = Color(0xFF4A2E07),
    onTertiaryContainer = Color(0xFFFDE5C2),
    error = DangerDark,
    onError = InverseInkDark,
    errorContainer = Color(0xFF4C1814),
    onErrorContainer = Color(0xFFFAD7D2),
    background = CanvasDark,
    onBackground = BrandDark,
    surface = SurfaceDark,
    onSurface = BrandDark,
    surfaceVariant = BubbleDark,
    onSurfaceVariant = BodyDark,
    outline = MutedDark,
    // Above surfaceContainerHighest so dividers remain visible on every container tier.
    outlineVariant = LineControlDark,
    // Warm neutral surface ladder: each step stays distinct from `surface` (#1A1917),
    // keeping circular badges and cards on `surface` clearly visible in dark mode.
    surfaceContainerLowest = Color(0xFF11100F),
    surfaceContainerLow = Color(0xFF201F1D),
    surfaceContainer = RaisedDark,
    surfaceContainerHigh = BubbleDark,
    surfaceContainerHighest = Color(0xFF2E2C29),
    inverseSurface = BubbleLight,
    inverseOnSurface = BrandLight,
    inversePrimary = BrandLight,
)

/**
 * Single Android app theme aligned with `packages/design-tokens` and iOS `Theme`.
 *
 * New UI is drawn by hand on Compose foundation from the shared components in `ui/components`,
 * not from Material components (see "Android UI" in the repository README). Take its look from
 * [NuphosTheme.colors], [NuphosTheme.shapes], and [NuphosTheme.type], and from [NuphosRadius],
 * [NuphosMotion], [IosText], [IosColor], and the `Local*` values this theme provides, not from
 * [MaterialTheme]. Don't rely on a Material component's own defaults.
 *
 * [MaterialTheme] stays underneath only for the Material components existing screens still use,
 * and carries the same palette, corner radii, and type scale, until those screens move over
 * (nuphos/nuphos#7372). [dynamicColor] (Material You wallpaper colors) remains opt-in so Android stays visually
 * consistent with iOS and Desktop by default.
 */
@Composable
fun NuphosTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit,
) {
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val context = LocalContext.current
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> DarkScheme
        else -> LightScheme
    }

    MaterialTheme(
        colorScheme = colorScheme,
        typography = NuphosTypography,
        shapes = NuphosShapes,
        content = {
            CompositionLocalProvider(
                LocalAttention provides if (darkTheme) AttentionDark else AttentionLight,
                LocalChatCanvas provides if (darkTheme) ChatCanvasDark else ChatCanvasLight,
                LocalAvatarGradient provides if (darkTheme) AvatarGradientDark else AvatarGradientLight,
                LocalAvatarForeground provides if (darkTheme) BrandLight else Color.White,
                LocalMuted provides if (darkTheme) MutedDark else MutedLight,
                LocalDarkTheme provides darkTheme,
                LocalNuphosColors provides if (darkTheme) NuphosDarkColors else NuphosLightColors,
                LocalNuphosShapes provides NuphosShapeTokens,
                LocalNuphosType provides NuphosTypeTokens,
                content = content,
            )
        },
    )
}

/** [NuphosTheme]'s own tokens, read from any composable inside it. New code takes its look from these. */
object NuphosTheme {
    val colors: NuphosColors
        @Composable @ReadOnlyComposable get() = LocalNuphosColors.current

    val shapes: NuphosShapeSet
        @Composable @ReadOnlyComposable get() = LocalNuphosShapes.current

    val type: NuphosTypeScale
        @Composable @ReadOnlyComposable get() = LocalNuphosType.current
}
