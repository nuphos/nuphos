package ai.nuphos.android.ui.theme

import androidx.compose.ui.graphics.Color

val BrandLight = Color(0xFF1C1A17)
val BrandDark = Color(0xFFF2F0EC)
val BrandTextLight = Color(0xFF2F4F7F)
val BrandTextDark = Color(0xFF7C9CCB)
val AvatarGradientLight = listOf(Color(0xFF5C5852), BrandLight)
val AvatarGradientDark = listOf(Color(0xFFB8B4AD), BrandDark)
/** iOS `Theme.surface`, which its chats sit on (`Theme.chatCanvas`). */
val ChatCanvasLight = Color(0xFFFCFBF9)
val ChatCanvasDark = Color(0xFF1A1917)
/** iOS `Theme.attention`. */
val AttentionLight = Color(0xFFB83A0A)
val AttentionDark = Color(0xFFF47A3F)
val CanvasLight = Color(0xFFF7F7F7)
val CanvasDark = Color(0xFF141414)
val SurfaceLight = Color(0xFFFFFFFF)
val SurfaceDark = Color(0xFF202024)
val BubbleLight = Color(0xFFE9E9EC)
val BubbleDark = Color(0xFF2A2A2E)
val MutedLight = Color(0xFF69645D)
val MutedDark = Color(0xFFA09C95)
/** iOS `Theme.success`. */
val SuccessLight = Color(0xFF2B7346)
val SuccessDark = Color(0xFF5FB57E)

/**
 * The tints a Bot's character may sit on (`avatar.*` in packages/design-tokens). The characters are
 * drawn for light discs, so the tints stay light in the dark theme. A Bot without one sits on white.
 */
private val AvatarBackgrounds = mapOf(
    "sand" to Color(0xFFF2E7D3), "peach" to Color(0xFFF8DCCB), "rose" to Color(0xFFF6D5DE), "lilac" to Color(0xFFE5DCF5),
    "sky" to Color(0xFFD6E6F7), "mint" to Color(0xFFD3EEDF), "sage" to Color(0xFFE1E9D1), "slate" to Color(0xFFE1E4EA),
)

/** The disc behind a Bot's character; none, unset or a tint this build doesn't know is white. */
fun avatarBackground(name: String?): Color = name?.let { AvatarBackgrounds[it] } ?: Color.White
