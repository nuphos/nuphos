package ai.nuphos.android.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max
import kotlin.math.min

class NuphosThemeTest {

    private fun contrastRatio(a: Color, b: Color): Float {
        val la = a.luminance()
        val lb = b.luminance()
        return (max(la, lb) + 0.05f) / (min(la, lb) + 0.05f)
    }

    @Test
    fun lightSchemeMatchesWarmDesignTokens() {
        assertEquals(Color(0xFFF5F4F2), LightScheme.background)
        assertEquals(Color(0xFFFCFBF9), LightScheme.surface)
        assertEquals(Color(0xFFFFFFFE), LightScheme.surfaceContainerLowest)
        assertEquals(Color(0xFFEEECE8), LightScheme.surfaceVariant)
        assertEquals(Color(0xFFEEECE8), LightScheme.surfaceContainerHigh)
        assertEquals(Color(0xFF1C1A17), LightScheme.primary)
        assertEquals(Color(0xFF1C1A17), LightScheme.onBackground)
        assertEquals(Color(0xFF1C1A17), LightScheme.onSurface)
        assertEquals(Color(0xFF5C5852), LightScheme.secondary)
        assertEquals(Color(0xFF5C5852), LightScheme.onSurfaceVariant)
        assertEquals(Color(0xFF69645D), LightScheme.outline)
        assertEquals(Color(0xFFE2DFDA), LightScheme.outlineVariant)
        assertEquals(Color(0xFFB91C1C), LightScheme.error)
        assertEquals(ChatCanvasLight, LightScheme.surface)
    }

    @Test
    fun darkSchemeMatchesWarmDesignTokensAndSeparatesSurfaceContainers() {
        assertEquals(Color(0xFF141312), DarkScheme.background)
        assertEquals(Color(0xFF1A1917), DarkScheme.surface)
        assertEquals(Color(0xFF242321), DarkScheme.surfaceContainer)
        assertEquals(Color(0xFF272624), DarkScheme.surfaceVariant)
        assertEquals(Color(0xFF272624), DarkScheme.surfaceContainerHigh)
        assertEquals(Color(0xFFF2F0EC), DarkScheme.primary)
        assertEquals(Color(0xFFF2F0EC), DarkScheme.onBackground)
        assertEquals(Color(0xFFF2F0EC), DarkScheme.onSurface)
        assertEquals(Color(0xFFB8B4AD), DarkScheme.secondary)
        assertEquals(Color(0xFFB8B4AD), DarkScheme.onSurfaceVariant)
        assertEquals(Color(0xFFA09C95), DarkScheme.outline)
        assertEquals(Color(0xFF33312E), DarkScheme.outlineVariant)
        assertEquals(Color(0xFFEF6252), DarkScheme.error)
        assertEquals(ChatCanvasDark, DarkScheme.surface)

        // Regression guard: surface and surfaceContainer must stay visually distinct in dark mode
        // so containers drawn on `surface` (such as Tasks runtime circles) never disappear.
        assertNotEquals(DarkScheme.surface, DarkScheme.surfaceContainer)
        val ladder = listOf(
            DarkScheme.surfaceContainerLowest,
            DarkScheme.background,
            DarkScheme.surface,
            DarkScheme.surfaceContainerLow,
            DarkScheme.surfaceContainer,
            DarkScheme.surfaceContainerHigh,
            DarkScheme.surfaceContainerHighest,
            DarkScheme.outlineVariant,
        )
        assertEquals("Dark surface ladder tiers must be unique", ladder.size, ladder.toSet().size)
        for (i in 0 until ladder.lastIndex) {
            assertTrue(
                "Dark ladder tier $i should be darker than tier ${i + 1}",
                ladder[i].luminance() < ladder[i + 1].luminance(),
            )
        }
    }

    @Test
    fun errorColorsHaveAccessibleContrastAndDropPastelPink() {
        assertNotEquals(Color(0xFFFFB4AB), DarkScheme.error)
        assertTrue(
            "Light error text on surface should meet WCAG AA",
            contrastRatio(LightScheme.error, LightScheme.surface) >= 4.5f,
        )
        assertTrue(
            "Light onError on error badge should meet WCAG AA",
            contrastRatio(LightScheme.onError, LightScheme.error) >= 4.5f,
        )
        assertTrue(
            "Dark error text on surface should meet WCAG AA",
            contrastRatio(DarkScheme.error, DarkScheme.surface) >= 4.5f,
        )
        assertTrue(
            "Dark error text on sunken surface should meet WCAG AA",
            contrastRatio(DarkScheme.error, DarkScheme.surfaceVariant) >= 4.5f,
        )
        assertTrue(
            "Dark onError on error badge should meet WCAG AA",
            contrastRatio(DarkScheme.onError, DarkScheme.error) >= 4.5f,
        )
    }

    @Test
    fun shapesAlignWithSingleIosCornerScale() {
        assertEquals(RoundedCornerShape(8.dp), NuphosShapes.extraSmall)
        assertEquals(NuphosRadius.button, NuphosShapes.small)
        assertEquals(NuphosRadius.card, NuphosShapes.medium)
        assertEquals(NuphosRadius.card, NuphosShapes.large)
        assertEquals(RoundedCornerShape(20.dp), NuphosShapes.extraLarge)
    }

    @Test
    fun typographyUsesTightNeutralTracking() {
        val neutralStyles = listOf(
            NuphosTypography.headlineSmall,
            NuphosTypography.titleLarge,
            NuphosTypography.titleMedium,
            NuphosTypography.titleSmall,
            NuphosTypography.bodyLarge,
            NuphosTypography.bodyMedium,
            NuphosTypography.bodySmall,
            NuphosTypography.labelLarge,
            NuphosTypography.labelMedium,
            NuphosTypography.labelSmall,
        )
        for (style in neutralStyles) {
            assertEquals(0.sp, style.letterSpacing)
        }
    }
}
