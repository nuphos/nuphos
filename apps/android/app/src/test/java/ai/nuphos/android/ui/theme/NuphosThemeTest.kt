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

    @Test
    fun lightTokensMatchTheMaterialSchemeNuphosThemeInstalls() {
        val tokens = NuphosLightColors
        assertEquals(LightScheme.background, tokens.canvas)
        assertEquals(LightScheme.surface, tokens.sheet)
        assertEquals(LightScheme.surfaceContainerLowest, tokens.raised)
        assertEquals(LightScheme.surfaceVariant, tokens.sunken)
        assertEquals(LightScheme.onSurface, tokens.textPrimary)
        assertEquals(LightScheme.secondary, tokens.textSecondary)
        assertEquals(LightScheme.outline, tokens.textTertiary)
        assertEquals(LightScheme.onPrimary, tokens.textInverse)
        assertEquals(LightScheme.outlineVariant, tokens.lineControl)
        assertEquals(LightScheme.primary, tokens.actionPrimary)
        assertEquals(LightScheme.tertiary, tokens.warning)
        assertEquals(LightScheme.error, tokens.danger)
    }

    @Test
    fun darkTokensMatchTheMaterialSchemeNuphosThemeInstalls() {
        val tokens = NuphosDarkColors
        assertEquals(DarkScheme.background, tokens.canvas)
        assertEquals(DarkScheme.surface, tokens.sheet)
        assertEquals(DarkScheme.surfaceContainer, tokens.raised)
        assertEquals(DarkScheme.surfaceVariant, tokens.sunken)
        assertEquals(DarkScheme.onSurface, tokens.textPrimary)
        assertEquals(DarkScheme.secondary, tokens.textSecondary)
        assertEquals(DarkScheme.outline, tokens.textTertiary)
        assertEquals(DarkScheme.onPrimary, tokens.textInverse)
        assertEquals(DarkScheme.outlineVariant, tokens.lineControl)
        assertEquals(DarkScheme.primary, tokens.actionPrimary)
        assertEquals(DarkScheme.tertiary, tokens.warning)
        assertEquals(DarkScheme.error, tokens.danger)
    }

    @Test
    fun statusTokensMatchDesignTokens() {
        assertEquals(Color(0xFF2B7346), NuphosLightColors.success)
        assertEquals(Color(0xFFA04606), NuphosLightColors.warning)
        assertEquals(Color(0xFFB83A0A), NuphosLightColors.attention)
        assertEquals(Color(0xFF2F4F7F), NuphosLightColors.textLink)
        assertEquals(Color(0xFF5FB57E), NuphosDarkColors.success)
        assertEquals(Color(0xFFF5A623), NuphosDarkColors.warning)
        assertEquals(Color(0xFFF47A3F), NuphosDarkColors.attention)
        assertEquals(Color(0xFF7C9CCB), NuphosDarkColors.textLink)
    }

    @Test
    fun tokensCarryWhatTheOlderColorNamesResolvedTo() {
        // `IosColor` and the `Local*` colors are older names for these tokens; they read the tokens now,
        // so each token must hold what the old name resolved to in its theme.
        assertEquals(SuccessLight, NuphosLightColors.success)
        assertEquals(AttentionLight, NuphosLightColors.attention)
        assertEquals(BrandTextLight, NuphosLightColors.textLink)
        assertEquals(LightScheme.error, NuphosLightColors.danger)
        assertEquals(LightScheme.outlineVariant, NuphosLightColors.lineControl)
        assertEquals(RaisedLight, NuphosLightColors.raised)
        assertEquals(MutedLight, NuphosLightColors.textTertiary)
        assertEquals(ChatCanvasLight, NuphosLightColors.sheet)

        assertEquals(SuccessDark, NuphosDarkColors.success)
        assertEquals(AttentionDark, NuphosDarkColors.attention)
        assertEquals(BrandTextDark, NuphosDarkColors.textLink)
        assertEquals(DarkScheme.error, NuphosDarkColors.danger)
        assertEquals(DarkScheme.outlineVariant, NuphosDarkColors.lineControl)
        assertEquals(RaisedDark, NuphosDarkColors.raised)
        assertEquals(MutedDark, NuphosDarkColors.textTertiary)
        assertEquals(ChatCanvasDark, NuphosDarkColors.sheet)
    }

    @Test
    fun shapeTokensMatchTheMaterialShapesNuphosThemeInstalls() {
        assertEquals(NuphosShapes.extraSmall, NuphosShapeTokens.compact)
        assertEquals(NuphosShapes.small, NuphosShapeTokens.button)
        assertEquals(NuphosShapes.medium, NuphosShapeTokens.card)
        assertEquals(NuphosShapes.large, NuphosShapeTokens.card)
        assertEquals(NuphosShapes.extraLarge, NuphosShapeTokens.large)
    }

    @Test
    fun typeTokensMatchTheMaterialTypographyNuphosThemeInstalls() {
        val type = NuphosTypeTokens
        assertEquals(NuphosTypography.displayLarge, type.displayLarge)
        assertEquals(NuphosTypography.displayMedium, type.displayMedium)
        assertEquals(NuphosTypography.displaySmall, type.displaySmall)
        assertEquals(NuphosTypography.headlineLarge, type.headlineLarge)
        assertEquals(NuphosTypography.headlineMedium, type.headlineMedium)
        assertEquals(NuphosTypography.headlineSmall, type.headlineSmall)
        assertEquals(NuphosTypography.titleLarge, type.titleLarge)
        assertEquals(NuphosTypography.titleMedium, type.titleMedium)
        assertEquals(NuphosTypography.titleSmall, type.titleSmall)
        assertEquals(NuphosTypography.bodyLarge, type.bodyLarge)
        assertEquals(NuphosTypography.bodyMedium, type.bodyMedium)
        assertEquals(NuphosTypography.bodySmall, type.bodySmall)
        assertEquals(NuphosTypography.labelLarge, type.labelLarge)
        assertEquals(NuphosTypography.labelMedium, type.labelMedium)
        assertEquals(NuphosTypography.labelSmall, type.labelSmall)
    }

    @Test
    fun spacingMatchesIosThemeSpace() {
        assertEquals(8.dp, NuphosSpacingTokens.small)
        assertEquals(12.dp, NuphosSpacingTokens.medium)
        assertEquals(16.dp, NuphosSpacingTokens.large)
        assertEquals(20.dp, NuphosSpacingTokens.page)
    }
}
