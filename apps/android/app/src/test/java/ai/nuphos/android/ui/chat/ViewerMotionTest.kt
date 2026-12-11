package ai.nuphos.android.ui.chat

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ViewerMotionTest {
    private fun assertNear(expected: Float, actual: Float) = assertEquals(expected, actual, .001f)

    @Test fun theSpringPassesItsSamplesAndSettlesWithoutOvershoot() {
        assertNear(0f, ViewerMotion.spring.transform(0f))
        assertNear(.143f, ViewerMotion.spring.transform(.1f))
        assertNear((.383f + .592f) / 2, ViewerMotion.spring.transform(.25f))
        assertNear(.982f, ViewerMotion.spring.transform(.9f))
        assertNear(1f, ViewerMotion.spring.transform(1f))
        var last = 0f
        for (step in 0..100) ViewerMotion.spring.transform(step / 100f).also { assertTrue(it in last..1f); last = it }
    }

    @Test fun aFlightCoversTheThumbnailAndCropsTheImageAsTheThumbnailDoes() {
        // A 300 × 200 image landing at (50, 400); its 96 square thumbnail at (200, 100).
        val flight = requireNotNull(ViewerFlight.between(Rect(200f, 100f, 296f, 196f), Rect(50f, 400f, 350f, 600f)))
        assertNear(48f, flight.dx)
        assertNear(-352f, flight.dy)
        assertNear(.48f, flight.scale)
        assertNear(50f, flight.insetX)
        assertNear(0f, flight.insetY)
    }

    @Test fun noFlightWithoutBothRects() {
        assertNull(ViewerFlight.between(Rect.Zero, Rect(0f, 0f, 10f, 10f)))
        assertNull(ViewerFlight.between(Rect(0f, 0f, 10f, 10f), Rect.Zero))
    }

    @Test fun zoomKeepsThePointUnderTheFingerInPlace() {
        // Twice as close around a point 100 right of centre: the centre moves 100 left.
        assertEquals(Offset(-100f, 0f), zoomAround(Offset.Zero, Offset(100f, 0f), 1f, 2f))
        assertEquals(Offset(-50f, 30f), zoomAround(Offset(-100f, 40f), Offset(100f, 0f), 2f, 1.5f).let { Offset(Math.round(it.x).toFloat(), Math.round(it.y).toFloat()) })
    }

    @Test fun aPanStopsAtTheImagesEdgesAndCentresWhatFits() {
        val view = Size(400f, 800f)
        // 300 × 2000 at 2×: 600 × 4000, 100 to spare on each side, 1600 above and below.
        assertEquals(Offset(100f, -1600f), boundedPan(Offset(500f, -5000f), Size(300f, 2000f), 2f, view))
        // At fit it stays centred.
        assertEquals(Offset.Zero, boundedPan(Offset(30f, 30f), Size(300f, 600f), 1f, view))
    }
}
