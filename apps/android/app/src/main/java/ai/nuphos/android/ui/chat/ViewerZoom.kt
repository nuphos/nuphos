package ai.nuphos.android.ui.chat

import java.text.NumberFormat
import java.util.Locale
import kotlin.math.abs
import kotlin.math.exp

/**
 * The viewer's zoom, as on the desktop app. A level is a multiple of the fitted size, so 1 shows the
 * image whole. What the bar reads out is the image's own pixels per dp: a photo wider than the phone
 * fits at, say, 42%, and 100% shows each of its pixels at one dp. [fit] is that share at level 1.
 */
internal object ViewerZoom {
    const val FIT = 1f
    /** How far −, + and the keys go in one step. */
    const val STEP = 1.5f
    /** The closest the viewer goes, 800%; fit never passes 100%, so this is always past four times fit. */
    private const val CLOSEST = 8f
    /** The % menu's choices in the image's own pixels; those no closer than fit are left out. */
    private val presets = listOf(.25f, .5f, 1f, 2f, 4f, CLOSEST)
    /** A pinch rarely lands exactly on a level: this close, as a share of it, counts as on it. */
    private const val SLACK = .01f

    /**
     * How much of an image [width] by [height] pixels shows when it fits a [viewWidth] by [viewHeight] dp
     * space: all of it while it is smaller, as a small image is not enlarged.
     */
    fun fit(width: Float, height: Float, viewWidth: Float, viewHeight: Float): Float =
        if (width <= 0f || height <= 0f || viewWidth <= 0f || viewHeight <= 0f) 1f
        else minOf(1f, viewWidth / width, viewHeight / height)

    fun max(fit: Float) = CLOSEST / fit
    fun clamp(level: Float, fit: Float) = level.coerceIn(FIT, max(fit))
    fun zoomed(level: Float) = level > FIT * (1 + SLACK)
    fun at(level: Float, target: Float) = abs(level - target) <= target * SLACK
    fun canZoomIn(level: Float, fit: Float) = level < max(fit) * (1 - SLACK)
    fun zoomIn(level: Float, fit: Float) = clamp(level * STEP, fit)
    fun zoomOut(level: Float, fit: Float) = clamp(level / STEP, fit).let { if (zoomed(it)) it else FIT }

    /** The % menu's levels after Fit. */
    fun presets(fit: Float): List<Float> = presets.filter { it > fit * (1 + SLACK) }.map { it / fit }

    /** Where a tap on the fitted image goes: its own pixels, and at least twice fit. */
    fun tapLevel(fit: Float) = clamp(maxOf(1f, fit * 2f) / fit, fit)

    /** How much one Ctrl + wheel event zooms: a notch counts as 40px of a desktop wheel, and no event for more. */
    fun wheel(notches: Float) = exp(-(notches * 40f).coerceIn(-40f, 40f) * .01f)

    fun percent(level: Float, fit: Float, locale: Locale): String =
        NumberFormat.getPercentInstance(locale).format((level * fit).toDouble())

    /** The whole percent for a screen reader. */
    fun wholePercent(level: Float, fit: Float) = kotlin.math.round(level * fit * 100).toInt()
}
