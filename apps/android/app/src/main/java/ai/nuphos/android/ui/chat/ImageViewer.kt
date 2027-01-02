package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.NuphosTheme
import android.os.Build
import android.view.WindowManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseIn
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.isCtrlPressed
import androidx.compose.ui.input.pointer.isMetaPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.util.lerp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The thumbnail's corners, which the image starts from as it grows, and the image's own once landed. */
private val THUMBNAIL_CORNER = 14.dp
private val IMAGE_CORNER = 8.dp
/** The fitted image keeps this far from the edges of its space, and so from the bar. */
private val IMAGE_INSET = 16.dp
/** How far the conversation behind is blurred, and how dark the scrim over it is in each theme. */
private val BLUR = 4.dp
private const val SCRIM_DARK = .32f
private const val SCRIM_LIGHT = .12f
/** How far an arrow key pans a zoomed image. */
private val ARROW_PAN = 40.dp

/**
 * The thumbnails a viewer opened from, by index, so its image grows out of one and shrinks back into it.
 * They are where the thumbnails are on screen now, and the small images they already show.
 */
internal class ViewerOpeners {
    private val places = HashMap<Int, Rect>()
    private val previews = HashMap<Int, ImageBitmap>()
    fun place(index: Int, rect: Rect) { places[index] = rect }
    fun show(index: Int, preview: ImageBitmap?) { if (preview == null) previews.remove(index) else previews[index] = preview }
    fun forget(index: Int) { places.remove(index); previews.remove(index) }
    fun place(index: Int): Rect? = places[index]
    fun preview(index: Int): ImageBitmap? = previews[index]
}

/**
 * The viewer's zoom: [level] times the fitted image, moved [offset] from the middle of its space. The
 * bar, the keys, a pinch and a tap all change it here, so every one stays inside the same bounds.
 */
@Stable
internal class ViewerZoomState(private val scope: CoroutineScope) {
    var level by mutableFloatStateOf(ViewerZoom.FIT)
        private set
    var offset by mutableStateOf(Offset.Zero)
        private set
    /** The fitted image's share of its own pixels; see [ViewerZoom]. */
    var fit by mutableFloatStateOf(1f)
        private set
    val zoomed get() = ViewerZoom.zoomed(level)
    private var image = Size.Zero
    private var view = Size.Zero
    private var glide: Job? = null

    /** The fitted image is [image] in a [view] of that size, both in px, and is [fit] of its own pixels. */
    fun measure(fit: Float, image: Size, view: Size) {
        this.fit = fit; this.image = image; this.view = view
        level = ViewerZoom.clamp(level, fit)
        offset = boundedPan(offset, image, level, view)
    }

    fun zoomIn() = zoomTo(ViewerZoom.zoomIn(level, fit))
    fun zoomOut() = zoomTo(ViewerZoom.zoomOut(level, fit))
    fun toFit() = zoomTo(ViewerZoom.FIT)
    /** A tap: from fit to the image's own pixels around [point], or back to fit, gliding there. */
    fun toggle(point: Offset) = zoomTo(if (zoomed) ViewerZoom.FIT else ViewerZoom.tapLevel(fit), point, glide = true)

    /** To [target] around [point], measured from the middle of the view. */
    fun zoomTo(target: Float, point: Offset = Offset.Zero, glide: Boolean = false) {
        this.glide?.cancel()
        val to = ViewerZoom.clamp(target, fit)
        val end = boundedPan(zoomAround(offset, point, level, to), image, to, view)
        if (!glide) { level = to; offset = end; return }
        val fromLevel = level
        val fromOffset = offset
        this.glide = scope.launch {
            animate(0f, 1f, animationSpec = tween(ViewerMotion.ZOOM_MS, easing = ViewerMotion.spring)) { t, _ ->
                level = lerp(fromLevel, to, t)
                offset = lerp(fromOffset, end, t)
            }
        }
    }

    /** A pinch by [change] around [point] while moving [pan], or Ctrl + wheel, which only zooms. */
    fun pinch(change: Float, point: Offset, pan: Offset = Offset.Zero) {
        glide?.cancel()
        val to = ViewerZoom.clamp(level * change, fit)
        offset = boundedPan(zoomAround(offset, point, level, to) + pan, image, to, view)
        level = to
    }

    fun pan(by: Offset) { offset = boundedPan(offset + by, image, level, view) }
    /**
     * Back to fit for a new page, forgetting the last page's measure until this one's arrives, so a
     * tap while it loads finds no image to zoom.
     */
    fun reset() { glide?.cancel(); level = ViewerZoom.FIT; offset = Offset.Zero; image = Size.Zero; view = Size.Zero }

    /** Where the image is drawn now, from the middle of its view; null before it is measured. */
    fun drawn(): Rect? = if (image == Size.Zero) null
        else Rect(offset - Offset(image.width * level / 2, image.height * level / 2), image * level)
}

/** How the viewer is shown: growing or fading in, settled, or on its way out. */
@Stable
private class ViewerShow {
    /** Along the flight from the thumbnail: 0 on it, 1 landed. Without a flight it stays at 1. */
    val progress = Animatable(1f)
    /** The viewer's content, faded in when there is no thumbnail to grow from, and out as it goes. */
    val fade = Animatable(0f)
    val scrim = Animatable(0f)
    var flight by mutableStateOf<ViewerFlight?>(null)
    /** Once the image has landed: the bar shows and takes touches, and the image zooms. */
    var settled by mutableStateOf(false)
    var closing by mutableStateOf(false)
    /** The viewer's window on screen. */
    var screen = Rect.Zero
    /** Where each composed page's fitted image is on screen, once it is known. */
    val landings = HashMap<Int, () -> Rect?>()
}

/** The image's crop as it flies: [x], [y] in from its sides, with corners of [radius], all in its own size. */
private data class FlightCrop(val x: Float, val y: Float, val radius: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) =
        Outline.Rounded(RoundRect(x, y, size.width - x, size.height - y, CornerRadius(radius)))
}

/** A note over the blurred conversation, on a surface of the theme so it reads in either. */
@Composable
internal fun ViewerNote(content: @Composable () -> Unit) {
    Surface(shape = RoundedCornerShape(IMAGE_CORNER), color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface, content = content)
}

@Composable
internal fun MessageImagePager(images: List<String>, initialIndex: Int, onPage: (Int) -> Unit = {}, loader: MessageImageLoader = inlineImageLoader, originalWriter: ImageOriginalWriter = ImageExports::writeInline,
    /** The items that are videos, as on iOS: they play in the same viewer as the images beside them. */
    videos: Set<String> = emptySet(), videoLoader: MessageVideoLoader? = null, onSaveVideo: ((String) -> Unit)? = null,
    /** Each item's file name where it is known, at the same index, for the bar to show. */
    names: List<String?> = emptyList(),
    /** The thumbnails it opened from, to grow out of and shrink back into; without them it fades. */
    openers: ViewerOpeners? = null,
    onDismiss: () -> Unit) {
    val show = remember { ViewerShow() }
    val close = { show.closing = true }
    val dismiss by rememberUpdatedState(onDismiss)
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val view = LocalView.current
        val window = (view.parent as? DialogWindowProvider)?.window
        val dark = LocalDarkTheme.current
        val blur = with(LocalDensity.current) { BLUR.roundToPx() }
        DisposableEffect(window, dark) {
            window?.let {
                // The viewer draws its own scrim over the blurred conversation and runs its own motion.
                it.setWindowAnimations(0)
                it.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    it.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
                    it.attributes = it.attributes.apply { blurBehindRadius = blur }
                }
                WindowCompat.getInsetsController(it, view).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            onDispose { }
        }
        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
            if (images.isEmpty()) {
                Surface(Modifier.fillMaxSize()) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                        Text(stringResource(R.string.chat_image_none))
                        NuphosTextButton(onClick = onDismiss) { Text(stringResource(R.string.chat_image_close)) }
                    }
                }
                return@CompositionLocalProvider
            }
            val first = initialIndex.coerceIn(images.indices)
            val pager = rememberPagerState(initialPage = first) { images.size }
            val scope = rememberCoroutineScope()
            val zoom = remember { ViewerZoomState(scope) }
            LaunchedEffect(pager.currentPage) { onPage(pager.currentPage) }
            val current = images[pager.currentPage]
            val video = current in videos
            val playing by rememberUpdatedState(video)
            val export = rememberImageExport(current, originalWriter)
            // One effect owns the whole show, so opening and closing never move the same animation at
            // once: a close first stops the opening wherever it is, even while it waits for the image's
            // place, and always ends in onDismiss.
            LaunchedEffect(Unit) {
                // It grows out of its thumbnail when it has one on screen, and fades in otherwise; the
                // scrim fades in with it and the bar waits until it lands.
                val opening = launch {
                    val from = openers?.place(first)
                    val landed = if (from == null) null else withTimeoutOrNull(300) {
                        var rect: Rect? = null
                        while (rect == null) { withFrameNanos { }; rect = show.landings[first]?.invoke() }
                        rect
                    }
                    val flight = if (from != null && landed != null && from.overlaps(show.screen)) ViewerFlight.between(from, landed) else null
                    if (flight != null) {
                        show.progress.snapTo(0f)
                        show.flight = flight
                        show.fade.snapTo(1f)
                        launch { show.scrim.animateTo(1f, tween(ViewerMotion.SCRIM_GROW_MS, easing = ViewerMotion.scrimEasing)) }
                        show.progress.animateTo(1f, tween(ViewerMotion.GROW_MS, easing = ViewerMotion.spring))
                        show.flight = null
                        show.settled = true
                    } else {
                        show.settled = true
                        launch { show.scrim.animateTo(1f, tween(ViewerMotion.SCRIM_MS, easing = ViewerMotion.scrimEasing)) }
                        show.fade.animateTo(1f, tween(ViewerMotion.FADE_MS, easing = LinearOutSlowInEasing))
                    }
                }
                snapshotFlow { show.closing }.first { it }
                opening.cancelAndJoin()
                // Blur and scrim go at once; an unzoomed image with its thumbnail on screen shrinks back
                // into it as it fades, and anything else fades out.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) window?.let {
                    it.clearFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
                    it.attributes = it.attributes.apply { blurBehindRadius = 0 }
                }
                show.scrim.snapTo(0f)
                show.settled = false
                val page = pager.currentPage
                val to = openers?.place(page)?.takeIf { it.overlaps(show.screen) }
                val landed = show.landings[page]?.invoke()
                val flight = if (to != null && landed != null && !playing && !zoom.zoomed) ViewerFlight.between(to, landed) else null
                if (flight != null) {
                    show.flight = flight
                    coroutineScope {
                        launch { show.fade.animateTo(0f, tween(ViewerMotion.SHRINK_MS, easing = EaseIn)) }
                        show.progress.animateTo(0f, tween(ViewerMotion.SHRINK_MS, easing = ViewerMotion.spring))
                    }
                } else show.fade.animateTo(0f, tween(ViewerMotion.SHRINK_MS, easing = EaseIn))
                dismiss()
            }
            val previous = { scope.launch { pager.scrollToPage((pager.currentPage - 1 + images.size) % images.size) }; Unit }
            val next = { scope.launch { pager.scrollToPage((pager.currentPage + 1) % images.size) }; Unit }
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { focus.requestFocus() }
            val arrow = with(LocalDensity.current) { ARROW_PAN.toPx() }
            val scrimAlpha = if (dark) SCRIM_DARK else SCRIM_LIGHT
            val bar by animateFloatAsState(if (show.settled) 1f else 0f, tween(if (show.settled) ViewerMotion.BAR_MS else 0), label = "bar")
            Box(Modifier.fillMaxSize()
                .drawBehind { drawRect(Color.Black, alpha = scrimAlpha * show.scrim.value) }
                .onGloballyPositioned { show.screen = Rect(it.positionOnScreen(), it.size.toSize()) }
                .onKeyEvent { event ->
                    if (event.type != KeyEventType.KeyDown || !show.settled) return@onKeyEvent false
                    val command = event.isCtrlPressed || event.isMetaPressed
                    val still = !video
                    when {
                        still && command && event.key in setOf(Key.Equals, Key.Plus, Key.NumPadAdd) -> zoom.zoomIn()
                        still && command && event.key in setOf(Key.Minus, Key.NumPadSubtract) -> zoom.zoomOut()
                        still && command && event.key in setOf(Key.Zero, Key.NumPad0) -> zoom.toFit()
                        command -> return@onKeyEvent false
                        still && zoom.zoomed && event.key == Key.DirectionLeft -> zoom.pan(Offset(arrow, 0f))
                        still && zoom.zoomed && event.key == Key.DirectionRight -> zoom.pan(Offset(-arrow, 0f))
                        still && zoom.zoomed && event.key == Key.DirectionUp -> zoom.pan(Offset(0f, arrow))
                        still && zoom.zoomed && event.key == Key.DirectionDown -> zoom.pan(Offset(0f, -arrow))
                        images.size > 1 && event.key == Key.DirectionLeft -> previous()
                        images.size > 1 && event.key == Key.DirectionRight -> next()
                        still && event.key in setOf(Key.Enter, Key.NumPadEnter, Key.Spacebar) -> zoom.toggle(Offset.Zero)
                        else -> return@onKeyEvent false
                    }
                    true
                }
                .focusRequester(focus).focusable()) {
                Column(Modifier.fillMaxSize().safeDrawingPadding().graphicsLayer { alpha = show.fade.value }) {
                    HorizontalPager(pager, Modifier.weight(1f).fillMaxWidth(), userScrollEnabled = show.settled && (video || !zoom.zoomed), beyondViewportPageCount = 0) { page ->
                        // Adjacent pages keep only placeholders, preventing multiple full-size decodes.
                        if (page == pager.currentPage) key(page, images[page]) {
                            if (images[page] in videos && videoLoader != null)
                                VideoPage(images[page], page, images.size, videoLoader, onSaveVideo?.let { save -> { save(images[page]) } })
                            else ZoomImage(images[page], page, images.size, zoom, loader, show, openers?.preview(page), onEmpty = close)
                        }
                    }
                    if (!video) export.status?.let { status ->
                        NuphosTheme(darkTheme = true) {
                            Surface(Modifier.align(Alignment.CenterHorizontally).padding(bottom = 8.dp), shape = RoundedCornerShape(10.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
                                Text(status, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp).semantics { liveRegion = LiveRegionMode.Polite })
                            }
                        }
                    }
                    // While the image grows or shrinks the bar is hidden, and touches and screen readers pass it by.
                    Box(Modifier.graphicsLayer { alpha = bar }) {
                        ViewerBar(ViewerPlace(pager.currentPage, images.size, names.getOrNull(pager.currentPage)),
                            zoom.takeUnless { video }, export.takeUnless { video },
                            onPrevious = previous, onNext = next, onClose = close,
                            modifier = if (show.settled) Modifier else Modifier.clearAndSetSemantics { })
                        if (!show.settled) Box(Modifier.matchParentSize().pointerInput(Unit) {
                            awaitPointerEventScope { while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() } }
                        })
                    }
                }
            }
        }
    }
}

/**
 * One image, fitted to its space with [IMAGE_INSET] to spare, at its own pixels at most; then zoomed
 * by a pinch, a tap, Ctrl + wheel or the bar. A tap beside it closes the viewer, through [onEmpty].
 * Until its full-size decode arrives it shows the thumbnail's [preview], so it can grow at once.
 */
@Composable
private fun ZoomImage(source: String, index: Int, count: Int, zoom: ViewerZoomState, loader: MessageImageLoader,
    show: ViewerShow, preview: ImageBitmap?, onEmpty: () -> Unit) {
    val load by imageLoad(source, 2048, loader)
    val bitmap = (load as? ImageLoad.Ready)?.bitmap ?: preview
    val density = LocalDensity.current
    var view by remember { mutableStateOf(IntSize.Zero) }
    val origin = remember { arrayOf(Offset.Unspecified) }
    val natural = remember(bitmap) { bitmap?.let { MessageImageDecoder.sourceSize(it) ?: IntSize(it.width, it.height) } }
    val inset = with(density) { (IMAGE_INSET * 2).toPx() }
    val fit = if (natural == null || view == IntSize.Zero) null
        else ViewerZoom.fit(natural.width.toFloat(), natural.height.toFloat(), (view.width - inset) / density.density, (view.height - inset) / density.density)
    val fitted = if (natural == null || fit == null) null else Size(natural.width * density.density * fit, natural.height * density.density * fit)
    // Each page starts at fit, with nothing measured: an effect that starts runs before the side
    // effects of the same composition, so this always comes before the page's own measure below.
    DisposableEffect(index) { zoom.reset(); onDispose { show.landings.remove(index) } }
    SideEffect {
        if (fit != null && fitted != null) zoom.measure(fit, fitted, view.toSize())
        show.landings[index] = {
            val at = origin[0]
            if (fitted == null || !at.isSpecified) null
            else Rect(at + Offset((view.width - fitted.width) / 2, (view.height - fitted.height) / 2), fitted)
        }
    }
    val transform = rememberTransformableState { centroid, change, pan, _ ->
        if (!show.settled) return@rememberTransformableState
        val middle = Offset(view.width / 2f, view.height / 2f)
        zoom.pinch(change, if (centroid.isSpecified) centroid - middle else Offset.Zero, pan)
    }
    val position = stringResource(R.string.chat_image_position, index + 1, count)
    val resources = LocalResources.current
    val zoomIn = stringResource(R.string.chat_image_zoom_in)
    val resetZoom = stringResource(R.string.chat_image_reset_zoom)
    val thumbnailCorner = with(density) { THUMBNAIL_CORNER.toPx() }
    val imageCorner = with(density) { IMAGE_CORNER.toPx() }
    Box(Modifier.fillMaxSize().clipToBounds()
        .onGloballyPositioned { origin[0] = it.positionOnScreen(); view = it.size }
        .transformable(transform, canPan = { zoom.zoomed })
        .pointerInput(Unit) {
            // Ctrl or ⌘ with the wheel zooms toward the pointer, as on the desktop app.
            awaitPointerEventScope {
                while (true) {
                    val event = awaitPointerEvent()
                    if (event.type != PointerEventType.Scroll || !show.settled) continue
                    if (!event.keyboardModifiers.isCtrlPressed && !event.keyboardModifiers.isMetaPressed) continue
                    val change = event.changes.firstOrNull() ?: continue
                    zoom.pinch(ViewerZoom.wheel(change.scrollDelta.y), change.position - Offset(size.width / 2f, size.height / 2f))
                    event.changes.forEach { it.consume() }
                }
            }
        }
        .pointerInput(Unit) {
            detectTapGestures(onTap = { point ->
                if (!show.settled) return@detectTapGestures
                val image = zoom.drawn()
                val from = point - Offset(size.width / 2f, size.height / 2f)
                if (image != null && image.contains(from)) zoom.toggle(from) else onEmpty()
            })
        }
        .semantics {
            contentDescription = position
            stateDescription = resources.getString(R.string.chat_image_zoom_percent, ViewerZoom.wholePercent(zoom.level, zoom.fit))
            customActions = listOf(
                CustomAccessibilityAction(zoomIn) { zoom.zoomIn(); true },
                CustomAccessibilityAction(resetZoom) { zoom.toFit(); true },
            )
        }, contentAlignment = Alignment.Center) {
        if (bitmap != null && fitted != null) {
            val size = with(density) { DpSize(fitted.width.toDp(), fitted.height.toDp()) }
            Image(bitmap, null, Modifier.size(size).graphicsLayer {
                val flight = show.flight
                val progress = show.progress.value
                val scale = if (flight == null) 1f else lerp(flight.scale, 1f, progress)
                val level = zoom.level
                scaleX = scale * level
                scaleY = scale * level
                translationX = zoom.offset.x + (flight?.dx ?: 0f) * (1 - progress)
                translationY = zoom.offset.y + (flight?.dy ?: 0f) * (1 - progress)
                val corner = if (flight == null) imageCorner else lerp(thumbnailCorner, imageCorner, progress)
                shape = FlightCrop((flight?.insetX ?: 0f) * (1 - progress), (flight?.insetY ?: 0f) * (1 - progress), corner / (scale * level))
                clip = true
            }, contentScale = ContentScale.FillBounds)
        } else ViewerNote {
            Text(stringResource(if (load == ImageLoad.Unavailable) R.string.chat_image_unavailable else R.string.chat_image_loading),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
        }
    }
}
