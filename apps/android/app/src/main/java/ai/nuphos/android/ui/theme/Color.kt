package ai.nuphos.android.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb

/**
 * The app's names for the shared color tokens, whose values `DesignTokens.generated.kt` holds
 * (generated from `packages/design-tokens/src/tokens.mjs`).
 *
 * Screens should consume colors through [NuphosTheme.colors] rather than hardcoding hex values.
 * [LocalAttention] and [LocalMuted] are older names for its `attention` and `textTertiary`,
 * [LocalChatCanvas] for its `sheet`, and most of [IosColor] for its other tokens; new code reads
 * [NuphosTheme.colors]. [androidx.compose.material3.MaterialTheme.colorScheme] carries the same
 * values for the Material components existing screens still use.
 */

// Ink & actions (`text.*`, `action.primary`)
val BrandLight = TextPrimaryLight
val BrandDark = TextPrimaryDark
val BodyLight = TextSecondaryLight
val BodyDark = TextSecondaryDark
val MutedLight = TextTertiaryLight
val MutedDark = TextTertiaryDark
val InverseInkLight = TextInverseLight
val InverseInkDark = TextInverseDark
val BrandTextLight = TextLinkLight
val BrandTextDark = TextLinkDark
val AvatarGradientLight = listOf(BodyLight, BrandLight)
val AvatarGradientDark = listOf(BodyDark, BrandDark)

// Warm surfaces (`surface.canvas`, `surface.sheet`, `surface.raised`, `surface.sunken`)
val CanvasLight = SurfaceCanvasLight
val CanvasDark = SurfaceCanvasDark
val SurfaceLight = SurfaceSheetLight
val SurfaceDark = SurfaceSheetDark
val RaisedLight = SurfaceRaisedLight
val RaisedDark = SurfaceRaisedDark
/** iOS `Theme.chatCanvas` aliases `Theme.surface` (`surface.sheet`). */
val ChatCanvasLight = SurfaceLight
val ChatCanvasDark = SurfaceDark
val BubbleLight = SurfaceSunkenLight
val BubbleDark = SurfaceSunkenDark

// Status (`status.success`, `status.warning`, `status.danger`, `status.attention`)
/** iOS `Theme.success`. */
val SuccessLight = StatusSuccessLight
val SuccessDark = StatusSuccessDark
val WarningLight = StatusWarningLight
val WarningDark = StatusWarningDark
/** Shared danger/destructive red (`status.danger` in packages/design-tokens). */
val DangerLight = StatusDangerLight
val DangerDark = StatusDangerDark
/** iOS `Theme.attention`. */
val AttentionLight = StatusAttentionLight
val AttentionDark = StatusAttentionDark

/**
 * The tints a Bot's character may sit on (`avatar.*` in packages/design-tokens). The characters are
 * drawn for light discs, so the tints stay light in the dark theme. A Bot without one sits on white.
 */
private val AvatarBackgrounds = mapOf(
    "sand" to AvatarSandLight, "peach" to AvatarPeachLight, "rose" to AvatarRoseLight, "lilac" to AvatarLilacLight,
    "sky" to AvatarSkyLight, "mint" to AvatarMintLight, "sage" to AvatarSageLight, "slate" to AvatarSlateLight,
)

/** Backgrounds drawn as an illustration (`assets/bot-avatar-backgrounds`) rather than a tint. */
private val AvatarScenes = listOf("winter-grove")

/** The bundled image of a picked scene; a tint, unset or a name this build doesn't know has none. */
fun avatarScene(name: String?): String? = name?.takeIf { it in AvatarScenes }?.let { "bot-avatar-backgrounds/$it.svg" }

/** Swatch order in Edit Bot, matching iOS `EditBotSheet.tints` (`"none"`, tints sorted by hex, then scenes). */
val AvatarBackgroundOrder: List<String> = listOf("none") +
    AvatarBackgrounds.entries.sortedBy { it.value.toArgb() and 0xFFFFFF }.map { it.key } + AvatarScenes

/** The disc behind a Bot's character; none, unset or a tint this build doesn't know is white. */
fun avatarBackground(name: String?): Color = name?.let { AvatarBackgrounds[it] } ?: Color.White
