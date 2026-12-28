package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import androidx.compose.foundation.Image
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource

/*
 * The buttons a header carries, as iOS 26 draws them. iOS gives these no drawing of their own: a plain
 * `Button { LucideIcon("chevron-left") }` in a `ToolbarItem` (LoginView.swift, MobileOnboardingPreview.swift),
 * the More menu's `Label("Task options", image: "lucide-ellipsis")` (ConversationView.swift) and a sheet's
 * `Button { LucideIcon("x") }` as `.cancellationAction` (RuntimeSetupGuide.swift) all become the system's
 * Liquid Glass circle, which reads as nearly opaque over the content, with a hairline and a glyph a little
 * smaller than it. Android has no such system bar, so [NuphosIconButton] draws that circle (44 across, a 16
 * glyph, sizes taken from the login screen's toolbar buttons, filled and outlined like the bar's title capsule), and these
 * only choose the glyph, the same Lucide ones iOS names:
 * back is `chevron-left` and mirrors in a right-to-left layout (the drawable is auto-mirrored, as
 * SwiftUI mirrors a `chevron.backward`), More is `ellipsis`, close is `x`, add is `plus`.
 */

/** A header's back button: a [NuphosIconButton] holding a chevron that points to the start edge. */
@Composable
fun NuphosBackButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
) = NuphosHeaderButton(R.drawable.login_chevron_left, onClick, contentDescription, modifier, enabled, interactionSource)

/** A header's More button, the horizontal ellipsis. A menu it opens is anchored by the caller, around this button. */
@Composable
fun NuphosMoreButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
) = NuphosHeaderButton(R.drawable.chat_lucide_ellipsis, onClick, contentDescription, modifier, enabled, interactionSource)

/** The close button of a sheet or a full-screen card, an X. */
@Composable
fun NuphosCloseButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
) = NuphosHeaderButton(R.drawable.dock_lucide_x, onClick, contentDescription, modifier, enabled, interactionSource)

/** The primary action of a sheet's header that adds something, a plus. */
@Composable
fun NuphosAddButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
) = NuphosHeaderButton(R.drawable.dock_lucide_plus, onClick, contentDescription, modifier, enabled, interactionSource)

/** A header button for any glyph: a [NuphosIconButton] with [icon] drawn in the tint the button gives its content. */
@Composable
fun NuphosHeaderButton(
    icon: Int,
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
) {
    NuphosIconButton(onClick, contentDescription, modifier, enabled, interactionSource) { tint: Color ->
        Image(painterResource(icon), contentDescription = null, colorFilter = ColorFilter.tint(tint))
    }
}
