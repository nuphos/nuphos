package ai.nuphos.android.desktop

import androidx.compose.ui.geometry.Offset

/** A top-left-origin transform shared by video, bitmap and remote input. */
internal data class DesktopViewport(val scale: Float = 1f, val translation: Offset = Offset.Zero) {
    fun transform(centroid: Offset, pan: Offset, zoom: Float, width: Float, height: Float): DesktopViewport {
        if (width <= 0f || height <= 0f || !zoom.isFinite() || zoom <= 0f) return this
        val next = (scale * zoom).coerceIn(1f, 4f)
        val ratio = next / scale
        val offset = centroid - (centroid - translation) * ratio + pan
        return DesktopViewport(next, Offset(
            offset.x.coerceIn(width * (1f - next), 0f),
            offset.y.coerceIn(height * (1f - next), 0f),
        ))
    }

    /** Move only far enough to reveal a remote pointer, preserving the zoom. */
    fun follow(point: Offset, width: Float, height: Float, remoteWidth: Int, remoteHeight: Int): DesktopViewport {
        if (scale <= 1f || width <= 0f || height <= 0f || remoteWidth <= 0 || remoteHeight <= 0 ||
            !point.x.isFinite() || !point.y.isFinite()) return this
        val projected = Offset(
            point.x.coerceIn(0f, (remoteWidth - 1).toFloat()) / remoteWidth * width * scale,
            point.y.coerceIn(0f, (remoteHeight - 1).toFloat()) / remoteHeight * height * scale,
        )
        fun reveal(position: Float, offset: Float, extent: Float): Float {
            val margin = minOf(24f, extent / 4f)
            val visible = position + offset
            val next = when {
                visible < margin -> margin - position
                visible > extent - margin -> extent - margin - position
                else -> offset
            }
            return next.coerceIn(extent * (1f - scale), 0f)
        }
        return copy(translation = Offset(reveal(projected.x, translation.x, width), reveal(projected.y, translation.y, height)))
    }

    fun remote(point: Offset, width: Float, height: Float, remoteWidth: Int, remoteHeight: Int): Offset {
        if (width <= 0f || height <= 0f || remoteWidth <= 0 || remoteHeight <= 0) return Offset.Zero
        val local = (point - translation) / scale
        return Offset(
            (local.x / width * remoteWidth).coerceIn(0f, (remoteWidth - 1).toFloat()),
            (local.y / height * remoteHeight).coerceIn(0f, (remoteHeight - 1).toFloat()),
        )
    }
}
