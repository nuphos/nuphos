package ai.nuphos.android.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

val LocalChatCanvas = staticCompositionLocalOf { ChatCanvasLight }
/** iOS `Theme.attention`: what waits on the reader, as a Bot's Task that needs input. */
val LocalAttention = staticCompositionLocalOf { AttentionLight }

val LocalAvatarForeground = androidx.compose.runtime.staticCompositionLocalOf { Color.White }
/** iOS `Theme.muted`: secondary words and marks, a step softer than `Theme.body` (the scheme's secondary). */
val LocalMuted = staticCompositionLocalOf { MutedLight }
val LocalAvatarGradient = androidx.compose.runtime.staticCompositionLocalOf { AvatarGradientLight }
/** Whether `NuphosTheme` is dark, for the few colours that differ by theme without a scheme role. */
val LocalDarkTheme = staticCompositionLocalOf { false }

private val LightScheme = lightColorScheme(
    primary = BrandLight,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFEEECE8),
    onPrimaryContainer = BrandLight,
    secondary = Color(0xFF5C5852),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFEEECE8),
    onSecondaryContainer = BrandLight,
    tertiary = Color(0xFFB45309),
    onTertiary = Color.White,
    tertiaryContainer = Color(0xFFFFE0B2),
    onTertiaryContainer = Color(0xFF3E1F00),
    error = Color(0xFFBA1A1A),
    onError = Color.White,
    errorContainer = Color(0xFFFFDAD6),
    onErrorContainer = Color(0xFF410002),
    background = CanvasLight,
    onBackground = Color(0xFF18181B),
    surface = SurfaceLight,
    onSurface = Color(0xFF18181B),
    surfaceVariant = BubbleLight,
    onSurfaceVariant = Color(0xFF52525B),
    outline = Color(0xFF84848C),
    outlineVariant = Color(0xFFD4D4D8),
    // Neutral surface tiers that match the iOS palette (`Theme.surface`,
    // `chatSurface`, `bubble`) instead of Material's violet-tinted defaults.
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = SurfaceLight,
    surfaceContainer = Color(0xFFF1F1F4),
    surfaceContainerHigh = BubbleLight,
    surfaceContainerHighest = Color(0xFFE1E1E5),
    inverseSurface = SurfaceDark,
    inverseOnSurface = Color.White,
    inversePrimary = BrandDark,
)

private val DarkScheme = darkColorScheme(
    primary = BrandDark,
    // iOS uses a light ink accent in dark appearance; filled controls need dark labels.
    onPrimary = Color(0xFF1A1917),
    primaryContainer = Color(0xFF272624),
    onPrimaryContainer = BrandDark,
    secondary = Color(0xFFB8B4AD),
    onSecondary = Color(0xFF1A1917),
    secondaryContainer = Color(0xFF272624),
    onSecondaryContainer = BrandDark,
    tertiary = Color(0xFFFFB74D),
    onTertiary = Color(0xFF4A2800),
    tertiaryContainer = Color(0xFF6B3C00),
    onTertiaryContainer = Color(0xFFFFE0B2),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF690005),
    errorContainer = Color(0xFF93000A),
    onErrorContainer = Color(0xFFFFDAD6),
    background = CanvasDark,
    onBackground = Color.White,
    surface = SurfaceDark,
    onSurface = Color.White,
    surfaceVariant = BubbleDark,
    onSurfaceVariant = Color(0xFFA1A1AA),
    outline = Color(0xFF71717A),
    // One step above surfaceContainerHighest, so a divider on the highest
    // tier is still visible.
    outlineVariant = Color(0xFF3F3F46),
    surfaceContainerLowest = Color(0xFF0F0F12),
    surfaceContainerLow = Color(0xFF1A1A1D),
    surfaceContainer = SurfaceDark,
    surfaceContainerHigh = BubbleDark,
    surfaceContainerHighest = Color(0xFF353539),
    inverseSurface = BubbleLight,
    inverseOnSurface = Color(0xFF18181B),
    inversePrimary = BrandLight,
)

/**
 * App theme. Brand colors are fixed so Android matches iOS and Desktop;
 * [dynamicColor] (Material You wallpaper colors) is opt-in, because on
 * Android 12+ it replaced the whole palette with the wallpaper's hue.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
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

    MaterialExpressiveTheme(
        colorScheme = colorScheme,
        motionScheme = MotionScheme.expressive(),
        typography = NuphosTypography,
        shapes = NuphosShapes,
        content = { CompositionLocalProvider(
            LocalAttention provides if (darkTheme) AttentionDark else AttentionLight,
            LocalChatCanvas provides if (darkTheme) ChatCanvasDark else ChatCanvasLight,
            LocalAvatarGradient provides if (darkTheme) AvatarGradientDark else AvatarGradientLight,
            LocalAvatarForeground provides if (darkTheme) Color(0xFF1C1A17) else Color.White,
            LocalMuted provides if (darkTheme) MutedDark else MutedLight,
            LocalDarkTheme provides darkTheme,
            content = content,
        ) },
    )
}
