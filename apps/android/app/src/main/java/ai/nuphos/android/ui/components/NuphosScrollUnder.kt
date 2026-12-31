package ai.nuphos.android.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.layer.CompositingStrategy
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp

/**
 * Content that scrolls under a bar, which blurs and tints what passes beneath it.
 *
 * The iOS basis (all in `apps/ios/Sources/nuphos-ios/`):
 * - `HomeView.swift` builds its tabs with SwiftUI's `TabView`/`Tab`, so on iOS 26 the system draws the
 *   floating tab bar as Liquid Glass and the lists run under it; the navigation bar's `toolbar` items are
 *   glass capsules (`glassEffect`; `.regularMaterial` before iOS 26) over the same scrolling content.
 * - Lists are plain SwiftUI `List`/`ScrollView` inside the safe area, so the system pads their first and
 *   last rows by the bar heights (the scroll edge effect), as `contentMargins` would, and the rows are
 *   visible through the bars while scrolling.
 *
 * Android has no system material for this, so the same three pieces are built here:
 * 1. [nuphosBackdropSource] records the scrolling content into a layer.
 * 2. [nuphosBackdropGlass] draws that layer again behind a bar, offset to line up, blurred with a
 *    [BlurEffect] (a `RenderEffect`, API 31+; the app's minSdk is 33, so it is always available) and washed
 *    with [tint], so the content shows through softly.
 * 3. [LocalNuphosChromeInsets] carries the bar heights to the lists, which add them to `contentPadding` so
 *    the first and last rows rest clear of the bars and can still scroll under them.
 *
 * Where blur is unavailable (a layer that cannot record, such as some layout previews) the wash is drawn on
 * its own, so [tint] must stay fairly opaque; callers pass 0.7 or more.
 */
@Stable
class NuphosBackdropState internal constructor(internal val layer: GraphicsLayer) {
    internal var sourceOrigin by mutableStateOf(Offset.Zero)
}

@Composable
fun rememberNuphosBackdropState(): NuphosBackdropState {
    val layer = rememberGraphicsLayer()
    return remember(layer) { NuphosBackdropState(layer) }
}

/** Marks the scrolling content that bars blur: it still draws as usual, and is recorded for [nuphosBackdropGlass]. */
fun Modifier.nuphosBackdropSource(state: NuphosBackdropState): Modifier =
    onGloballyPositioned { state.sourceOrigin = it.boundsInRoot().topLeft }
        .drawWithContent {
            state.layer.record { this@drawWithContent.drawContent() }
            drawLayer(state.layer)
        }

/**
 * A bar's translucent background: the source content blurred by [blurRadius] and washed with [tint], clipped
 * to [shape]. It draws behind the bar's own content.
 */
@Composable
fun Modifier.nuphosBackdropGlass(
    state: NuphosBackdropState,
    tint: Color,
    shape: Shape,
    blurRadius: Dp = 24.dp,
): Modifier {
    var origin by remember { mutableStateOf(Offset.Zero) }
    val blurLayer = rememberGraphicsLayer()
    return onGloballyPositioned { origin = it.boundsInRoot().topLeft }
        .drawBehind {
            val outline = shape.createOutline(size, layoutDirection, this)
            val clip = Path().apply {
                when (outline) {
                    is Outline.Rectangle -> addRect(outline.rect)
                    is Outline.Rounded -> addRoundRect(outline.roundRect)
                    is Outline.Generic -> addPath(outline.path)
                }
            }
            val radius = blurRadius.toPx()
            blurLayer.renderEffect = BlurEffect(radius, radius, TileMode.Clamp)
            blurLayer.record(IntSize(size.width.toInt(), size.height.toInt())) {
                translate(state.sourceOrigin.x - origin.x, state.sourceOrigin.y - origin.y) {
                    drawLayer(state.layer)
                }
            }
            clipPath(clip) {
                drawLayer(blurLayer)
                drawRect(tint, Offset.Zero, Size(size.width, size.height))
            }
        }
}

/** The screen edge a [nuphosBackdropEdgeFade] is densest at. */
enum class NuphosFadeEdge { Top, Bottom }

/**
 * Stops of [nuphosBackdropEdgeFade], as fractions of the bar's height measured from the screen edge.
 * The blur stays full over the status bar and the bar's upper part, then the blur and the wash both fade to
 * nothing at the bar's inner edge, where the list rests at rest.
 */
object NuphosEdgeFadeDefaults {
    /** Wash alpha at the screen edge; dense enough that text scrolled under the status bar does not read. */
    const val EDGE_ALPHA = 1f
    /** Wash alpha halfway down the bar. */
    const val MID_ALPHA = 0.97f
    /** Fraction of the bar over which the blur stays full before it fades out. */
    const val BLUR_HOLD = 0.7f
    val BlurRadius = 24.dp
    /**
     * The clear band a floating composer keeps above its card, inside its bottom edge fade, so the transcript
     * fades out before the card (iOS's scroll edge effect reaches above a `safeAreaInset` composer) and the
     * last message rests this far clear of it.
     */
    val ComposerFadeBand = 20.dp
}

/**
 * A bar's background in the style of iOS 26's scroll edge effect, which the iOS app gets from the system for
 * its navigation bar and tab bar (no custom code in `apps/ios`): the content under the bar is blurred and
 * washed most at the screen [edge] and less towards the content, so it fades out as it scrolls under the bar
 * rather than sitting behind one even sheet.
 *
 * The blur is masked with a vertical gradient (an offscreen layer composited with [BlendMode.DstIn]), and the
 * [tint] wash runs from [NuphosEdgeFadeDefaults.EDGE_ALPHA] at the edge to clear; [tint]'s own alpha is ignored.
 * That is one extra offscreen layer the size of the bar on top of the blur [nuphosBackdropGlass] already pays.
 * Blur needs a `RenderEffect` (API 31); the app's minSdk is 33, so there is no older path to fall back to.
 * Where the layer cannot record (some layout previews) the gradient wash still draws alone.
 */
@Composable
fun Modifier.nuphosBackdropEdgeFade(
    state: NuphosBackdropState,
    tint: Color,
    edge: NuphosFadeEdge,
    blurRadius: Dp = NuphosEdgeFadeDefaults.BlurRadius,
): Modifier {
    var origin by remember { mutableStateOf(Offset.Zero) }
    val blurLayer = rememberGraphicsLayer()
    val maskedLayer = rememberGraphicsLayer()
    return onGloballyPositioned { origin = it.boundsInRoot().topLeft }
        .drawBehind {
            val layerSize = IntSize(size.width.toInt(), size.height.toInt())
            if (layerSize.width <= 0 || layerSize.height <= 0) return@drawBehind
            // From the screen edge (fraction 0) to the content side (fraction 1).
            val (fromY, toY) = if (edge == NuphosFadeEdge.Top) 0f to size.height else size.height to 0f
            val radius = blurRadius.toPx()
            blurLayer.renderEffect = BlurEffect(radius, radius, TileMode.Clamp)
            blurLayer.record(layerSize) {
                translate(state.sourceOrigin.x - origin.x, state.sourceOrigin.y - origin.y) {
                    drawLayer(state.layer)
                }
            }
            maskedLayer.compositingStrategy = CompositingStrategy.Offscreen
            maskedLayer.record(layerSize) {
                drawLayer(blurLayer)
                drawRect(
                    Brush.verticalGradient(
                        0f to Color.Black,
                        NuphosEdgeFadeDefaults.BLUR_HOLD to Color.Black,
                        1f to Color.Transparent,
                        startY = fromY,
                        endY = toY,
                    ),
                    blendMode = BlendMode.DstIn,
                )
            }
            drawLayer(maskedLayer)
            drawRect(
                Brush.verticalGradient(
                    0f to tint.copy(alpha = NuphosEdgeFadeDefaults.EDGE_ALPHA),
                    0.88f to tint.copy(alpha = NuphosEdgeFadeDefaults.MID_ALPHA),
                    1f to tint.copy(alpha = 0f),
                    startY = fromY,
                    endY = toY,
                ),
            )
        }
}

/**
 * The band a floating composer keeps above its card ([NuphosEdgeFadeDefaults.ComposerFadeBand]): clear at its top,
 * [canvas] at the card, so what scrolls under it fades into the card's opaque surround instead of being cut off.
 * It is the only fade there: no [nuphosBackdropEdgeFade] blur under it, which smeared bubbles into a grey band.
 */
@Composable
fun NuphosComposerFadeBand(canvas: Color) {
    androidx.compose.foundation.layout.Spacer(
        Modifier.fillMaxWidth()
            .height(NuphosEdgeFadeDefaults.ComposerFadeBand)
            // Eased rather than linear, so neither end of the band reads as an edge.
            .background(Brush.verticalGradient(
                0f to canvas.copy(alpha = 0f),
                0.5f to canvas.copy(alpha = 0.7f),
                1f to canvas,
            ))
            .testTag("composer-fade-band"),
    )
}

/**
 * The space the bars over the content take, which a list adds to its `contentPadding` so the first and last
 * rows are not covered at rest (iOS's scroll edge insets). Zero where nothing floats over the content.
 */
val LocalNuphosChromeInsets = compositionLocalOf { PaddingValues(0.dp) }

/**
 * For a control pinned to the bottom of the content: it is left out while its top would be under the bars over the
 * content, and is back once there is room, as iOS's `latestButton` (TranscriptList.swift). Goes after the padding
 * that lifts the control off the bottom edge.
 */
@Composable
internal fun Modifier.nuphosClearOfTopBar(): Modifier {
    val bar = LocalNuphosChromeInsets.current.calculateTopPadding()
    return layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        layout(placeable.width, placeable.height) {
            if (constraints.maxHeight - placeable.height >= bar.roundToPx()) placeable.place(0, 0)
        }
    }
}

/**
 * A Scaffold's content that runs under its top bar: it takes the scaffold's [padding] everywhere except the top,
 * where the bar's height goes to [LocalNuphosChromeInsets] for the list to add to its `contentPadding`.
 */
@Composable
fun NuphosScrollUnderColumn(
    padding: PaddingValues,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val direction = LocalLayoutDirection.current
    CompositionLocalProvider(LocalNuphosChromeInsets provides PaddingValues(top = padding.calculateTopPadding())) {
        Column(
            Modifier
                .fillMaxSize()
                .padding(
                    start = padding.calculateStartPadding(direction),
                    end = padding.calculateEndPadding(direction),
                    bottom = padding.calculateBottomPadding(),
                )
                .consumeWindowInsets(padding)
                .then(modifier),
            content = content,
        )
    }
}
