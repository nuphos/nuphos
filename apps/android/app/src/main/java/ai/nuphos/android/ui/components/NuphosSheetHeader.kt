package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The numbers [NuphosSheetHeader] is built from.
 *
 * Source on iOS: every sheet is a `NavigationStack` with `.navigationBarTitleDisplayMode(.inline)`
 * (`ProfileSheet`, `NewBotSheet`, `EditBotSheet`, `NewGroupChatSheet`, `ShareSessionSheet`,
 * `ChannelMembersSheet`, `CredentialPickerSheet`, `ToolDetailSheet`, and `HomeView`'s New Task and
 * workspace sheets): the title is centred; a close-only sheet puts an X (`LucideIcon("x")`) at the
 * leading edge as `.cancellationAction`; a form puts `Cancel` there and its commit (`Save`,
 * `Create`, `Add`) at the trailing edge as `.confirmationAction`; a list or detail sheet puts
 * `Done` at the trailing edge. On iOS 26 each of those toolbar buttons is a glass circle or
 * capsule, which is what [NuphosIconButton] and [NuphosSheetTextAction] draw.
 */
object NuphosSheetHeaderDefaults {
    /** The same 56 as [NuphosTopBarDefaults.Height]: a 48 tap area with 4 above and below. */
    val Height: Dp = NuphosTopBarDefaults.Height
    /**
     * Space between the sheet's top edge and the header row. Measured on an iPhone 17 simulator
     * (iOS 27.3, Account and New Task sheets): the glass button's top is 16pt below the sheet's top
     * edge, 6dp of which is the row's own centring, so the row starts 10dp down.
     */
    val TopInset: Dp = 10.dp
    /** Space between the sheet's edge and the first button's tap area. */
    val HorizontalPadding: Dp = NuphosTopBarDefaults.HorizontalPadding
    /** The glass capsule's height, the same as [NuphosIconButtonDefaults.Size]. */
    val TextActionHeight: Dp = NuphosIconButtonDefaults.Size
    /** The capsule's padding on each side of its label. */
    val TextActionPadding: Dp = 16.dp
}

/**
 * The header of a bottom sheet as iOS draws a sheet's inline navigation bar: [onClose] (or
 * [leading]) at the start, a centred [title] and [actions] at the end.
 *
 * When only [onClose] is given the start is an X in a [NuphosIconButton] circle, as the Account
 * sheet's `Close account`; pass [leading] with a [NuphosSheetTextAction] for the `Cancel` of a form
 * instead. [actions] is a row slot for the commit, `Done` or `Save`. The title stays centred
 * while there is room, and shrinks, never overlapping a button, when there is not.
 */
@Composable
fun NuphosSheetHeader(
    title: String,
    modifier: Modifier = Modifier,
    onClose: (() -> Unit)? = null,
    closeContentDescription: String = "",
    closeModifier: Modifier = Modifier,
    titleModifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Layout(
        modifier = modifier
            .fillMaxWidth()
            .padding(top = NuphosSheetHeaderDefaults.TopInset)
            .heightIn(min = NuphosSheetHeaderDefaults.Height)
            .padding(horizontal = NuphosSheetHeaderDefaults.HorizontalPadding),
        content = {
            Box(Modifier.layoutId(SheetStartSlot)) {
                when {
                    leading != null -> leading()
                    onClose != null -> NuphosIconButton(onClick = onClose, contentDescription = closeContentDescription, modifier = closeModifier) { tint ->
                        Image(painterResource(R.drawable.dock_lucide_x), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                    }
                }
            }
            Text(
                text = title,
                style = IosText.headline,
                color = NuphosTheme.colors.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.layoutId(SheetTitleSlot).then(titleModifier).semantics { heading() },
            )
            Row(Modifier.layoutId(SheetEndSlot), verticalAlignment = Alignment.CenterVertically, content = actions)
        },
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val start = measurables.first { it.layoutId == SheetStartSlot }.measure(loose)
        val end = measurables.first { it.layoutId == SheetEndSlot }.measure(loose)
        val titleMax = NuphosTopBarDefaults.titleMaxWidth(constraints.maxWidth, start.width, end.width, NuphosTopBarDefaults.TitleGap.roundToPx())
        val titlePlaceable = measurables.first { it.layoutId == SheetTitleSlot }.measure(loose.copy(maxWidth = titleMax))
        val width = constraints.maxWidth
        val height = maxOf(constraints.minHeight, start.height, end.height, titlePlaceable.height)
        layout(width, height) {
            start.placeRelative(0, (height - start.height) / 2)
            end.placeRelative(width - end.width, (height - end.height) / 2)
            titlePlaceable.placeRelative((width - titlePlaceable.width) / 2, (height - titlePlaceable.height) / 2)
        }
    }
}

/**
 * A sheet header's text button (`Cancel`, `Done`, `Save`) as iOS 26 draws a toolbar button with a
 * title: the glass of [NuphosIconButton] stretched to a capsule around the label. [emphasized] is
 * the commit (`.confirmationAction`), drawn semibold.
 */
@Composable
fun NuphosSheetTextAction(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    emphasized: Boolean = false,
) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    Box(
        modifier = modifier
            .defaultMinSize(minWidth = NuphosIconButtonDefaults.TouchTarget, minHeight = NuphosIconButtonDefaults.TouchTarget)
            .alpha(NuphosIconButtonDefaults.alphaFor(pressed, enabled))
            .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .heightIn(min = NuphosSheetHeaderDefaults.TextActionHeight)
                .defaultMinSize(minWidth = NuphosIconButtonDefaults.Size)
                .background(NuphosIconButtonDefaults.containerColor(), CircleShape)
                .border(NuphosIconButtonDefaults.BorderWidth, NuphosIconButtonDefaults.borderColor(), CircleShape)
                .padding(horizontal = NuphosSheetHeaderDefaults.TextActionPadding),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text,
                style = IosText.body.copy(fontWeight = if (emphasized) FontWeight.SemiBold else FontWeight.Normal),
                color = NuphosIconButtonDefaults.contentColor(enabled),
                maxLines = 1,
            )
        }
    }
}

/**
 * Lays a [NuphosSheetHeader] out [inset] wider on each side, for one that sits inside content padded by
 * [inset], so its buttons keep the sheet's own 14 from the edge whatever the content's padding is.
 */
fun Modifier.outsetHorizontally(inset: Dp): Modifier = layout { measurable, constraints ->
    val extra = inset.roundToPx() * 2
    val placeable = measurable.measure(constraints.copy(minWidth = constraints.maxWidth + extra, maxWidth = constraints.maxWidth + extra))
    layout(constraints.maxWidth, placeable.height) { placeable.place(-extra / 2, 0) }
}

/** The fade a floating header draws behind itself: dense at the top, clear at its lower edge. */
internal fun nuphosSoftTopEdge(canvas: Color): Brush = Brush.verticalGradient(
    0f to canvas,
    0.55f to canvas.copy(alpha = 0.95f),
    1f to canvas.copy(alpha = 0f),
)

private const val SheetStartSlot = "start"
private const val SheetTitleSlot = "title"
private const val SheetEndSlot = "end"

/**
 * A sheet's [header] floating over its [content], as iOS 26 draws a sheet's navigation bar: the content runs behind
 * the bar, which is clear of any hard edge. What scrolls under it fades into [canvas] over the bar's own height,
 * dense at the top (where the buttons sit) and clear at the bottom, so nothing is cut off by a band.
 *
 * [content] is laid out the full height and reads the bar's height from [LocalNuphosSheetTopInset]; its scroller
 * adds that as top padding ([nuphosSheetTopInset] for a `verticalScroll`, `contentPadding` for a lazy list), so at rest the
 * first row sits right under the bar exactly where a plain `Column { header; content }` put it.
 */
@Composable
fun NuphosSheetTopBar(
    header: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    // The sheet's own colour, so the bar is no band over a sheet that is not on the background colour.
    canvas: Color = LocalNuphosSheetContainer.current.takeOrElse { MaterialTheme.colorScheme.background },
    content: @Composable () -> Unit,
) {
    SubcomposeLayout(modifier) { constraints ->
        val loose = constraints.copy(minWidth = constraints.maxWidth, minHeight = 0)
        val headerPlaceable = subcompose("header") {
            Box(
                Modifier.drawBehind {
                    drawRect(nuphosSoftTopEdge(canvas))
                },
            ) { header() }
        }.first().measure(loose)
        val insetDp = headerPlaceable.height.toDp()
        val contentPlaceable = subcompose("content") {
            CompositionLocalProvider(LocalNuphosSheetTopInset provides insetDp) { content() }
        }.first().measure(constraints)
        layout(contentPlaceable.width, contentPlaceable.height) {
            contentPlaceable.place(0, 0)
            headerPlaceable.place(0, 0)
        }
    }
}

/** Top padding for a sheet's scroll content, the height of the [NuphosSheetTopBar] over it; apply after `verticalScroll`. */
@Composable
fun Modifier.nuphosSheetTopInset(): Modifier = padding(top = LocalNuphosSheetTopInset.current)

/** A lazy list's `contentPadding` under a [NuphosSheetTopBar]: [vertical] at the end, and the bar's height added at the top. */
@Composable
fun nuphosSheetContentPadding(horizontal: Dp = 0.dp, vertical: Dp = 0.dp): androidx.compose.foundation.layout.PaddingValues =
    androidx.compose.foundation.layout.PaddingValues(start = horizontal, end = horizontal, top = vertical + LocalNuphosSheetTopInset.current, bottom = vertical)

/** The container colour of the [NuphosModalBottomSheet] around this content; unspecified outside one. */
val LocalNuphosSheetContainer = androidx.compose.runtime.compositionLocalOf { Color.Unspecified }

/** The height of the [NuphosSheetTopBar] over this content; zero where the content has no bar floating over it. */
val LocalNuphosSheetTopInset = androidx.compose.runtime.compositionLocalOf { 0.dp }

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosSheetHeaderPreview() {
    NuphosTheme(darkTheme = false) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            NuphosSheetHeader(title = "Account", onClose = {}, closeContentDescription = "Close")
            NuphosSheetHeader(
                title = "Edit profile",
                leading = { NuphosSheetTextAction("Cancel", {}) },
                actions = { NuphosSheetTextAction("Save", {}, emphasized = true) },
            )
        }
    }
}
