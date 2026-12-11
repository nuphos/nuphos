package ai.nuphos.android.ui.chat

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size

/** The viewer's motion, with the desktop app's timings; the system's animation setting scales them all. */
internal object ViewerMotion {
    /** The image grows out of its thumbnail, */
    const val GROW_MS = 300
    /** and shrinks back into it when closed unzoomed with the thumbnail on screen. */
    const val SHRINK_MS = 220
    /** Without a thumbnail to grow from, it fades in. */
    const val FADE_MS = 200
    /** A tap between fit and zoomed in. */
    const val ZOOM_MS = 250
    /** The scrim behind it fades in this fast while the image grows, */
    const val SCRIM_GROW_MS = 100
    /** and faster still when it only fades. */
    const val SCRIM_MS = 50
    /** The bar waits for the image to land, then fades in. */
    const val BAR_MS = 150

    /** A spring that settles without overshoot, sampled at eleven even steps. */
    private val samples = floatArrayOf(0f, .143f, .383f, .592f, .743f, .844f, .907f, .946f, .969f, .982f, 1f)
    val spring = Easing { t ->
        val at = t.coerceIn(0f, 1f) * (samples.size - 1)
        val step = at.toInt().coerceAtMost(samples.size - 2)
        samples[step] + (samples[step + 1] - samples[step]) * (at - step)
    }
    val scrimEasing = CubicBezierEasing(.25f, 1f, .5f, 1f)
}

/**
 * How the fitted image is drawn over its thumbnail at the start of a grow: moved by [dx], [dy], scaled
 * by [scale] to cover the thumbnail, and cropped by [insetX], [insetY] (in the image's own size) as
 * the thumbnail crops it.
 */
internal data class ViewerFlight(val dx: Float, val dy: Float, val scale: Float, val insetX: Float, val insetY: Float) {
    companion object {
        fun between(thumbnail: Rect, image: Rect): ViewerFlight? {
            if (thumbnail.width <= 0f || thumbnail.height <= 0f || image.width <= 0f || image.height <= 0f) return null
            val scale = maxOf(thumbnail.width / image.width, thumbnail.height / image.height)
            return ViewerFlight(thumbnail.center.x - image.center.x, thumbnail.center.y - image.center.y, scale,
                (image.width - thumbnail.width / scale) / 2, (image.height - thumbnail.height / scale) / 2)
        }
    }
}

/** Where the image's centre goes, from the view's centre, when it zooms [from] → [to] around [point] (also from the centre). */
internal fun zoomAround(offset: Offset, point: Offset, from: Float, to: Float): Offset = point - (point - offset) * (to / from)

/**
 * Keeps an image of [image] size at [level] times it over the [view] where it is larger, so no pan
 * shows past its edge, and centred where it is smaller.
 */
internal fun boundedPan(offset: Offset, image: Size, level: Float, view: Size): Offset {
    val x = ((image.width * level - view.width) / 2).coerceAtLeast(0f)
    val y = ((image.height * level - view.height) / 2).coerceAtLeast(0f)
    return Offset(offset.x.coerceIn(-x, x), offset.y.coerceIn(-y, y))
}
