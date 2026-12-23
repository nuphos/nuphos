package ai.nuphos.android.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb

/**
 * Semantic color tokens mirrored from `packages/design-tokens/src/tokens.mjs` and
 * `apps/ios/Shared/Theme.swift`.
 *
 * Screens should consume colors through [NuphosTheme.colors] rather than hardcoding hex values.
 * [LocalAttention] and [LocalMuted] are older names for its `attention` and `textTertiary`,
 * [LocalChatCanvas] for its `sheet`, and most of [IosColor] for its other tokens; new code reads
 * [NuphosTheme.colors]. [androidx.compose.material3.MaterialTheme.colorScheme] carries the same
 * values for the Material components existing screens still use.
 */

// Ink & actions (`text.*`, `action.primary`)
val BrandLight = Color(0xFF1C1A17)
val BrandDark = Color(0xFFF2F0EC)
val BodyLight = Color(0xFF5C5852)
val BodyDark = Color(0xFFB8B4AD)
val MutedLight = Color(0xFF69645D)
val MutedDark = Color(0xFFA09C95)
val InverseInkLight = Color(0xFFFCFBF9)
val InverseInkDark = Color(0xFF1A1917)
val BrandTextLight = Color(0xFF2F4F7F)
val BrandTextDark = Color(0xFF7C9CCB)
val AvatarGradientLight = listOf(BodyLight, BrandLight)
val AvatarGradientDark = listOf(BodyDark, BrandDark)

// Warm surfaces (`surface.canvas`, `surface.sheet`, `surface.raised`, `surface.sunken`)
val CanvasLight = Color(0xFFF5F4F2)
val CanvasDark = Color(0xFF141312)
val SurfaceLight = Color(0xFFFCFBF9)
val SurfaceDark = Color(0xFF1A1917)
val RaisedLight = Color(0xFFFFFFFE)
val RaisedDark = Color(0xFF242321)
/** iOS `Theme.chatCanvas` aliases `Theme.surface` (`surface.sheet`). */
val ChatCanvasLight = SurfaceLight
val ChatCanvasDark = SurfaceDark
val BubbleLight = Color(0xFFEEECE8)
val BubbleDark = Color(0xFF272624)

// Control strokes (`line.control`)
val LineControlLight = Color(0xFFE2DFDA)
val LineControlDark = Color(0xFF33312E)

// Status (`status.success`, `status.warning`, `status.danger`, `status.attention`)
/** iOS `Theme.success`. */
val SuccessLight = Color(0xFF2B7346)
val SuccessDark = Color(0xFF5FB57E)
val WarningLight = Color(0xFFA04606)
val WarningDark = Color(0xFFF5A623)
/** Shared danger/destructive red (`status.danger` in packages/design-tokens). */
val DangerLight = Color(0xFFB91C1C)
val DangerDark = Color(0xFFEF6252)
/** iOS `Theme.attention`. */
val AttentionLight = Color(0xFFB83A0A)
val AttentionDark = Color(0xFFF47A3F)

/**
 * The tints a Bot's character may sit on (`avatar.*` in packages/design-tokens). The characters are
 * drawn for light discs, so the tints stay light in the dark theme. A Bot without one sits on white.
 */
private val AvatarBackgrounds = mapOf(
    "sand" to Color(0xFFF2E7D3), "peach" to Color(0xFFF8DCCB), "rose" to Color(0xFFF6D5DE), "lilac" to Color(0xFFE5DCF5),
    "sky" to Color(0xFFD6E6F7), "mint" to Color(0xFFD3EEDF), "sage" to Color(0xFFE1E9D1), "slate" to Color(0xFFE1E4EA),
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
