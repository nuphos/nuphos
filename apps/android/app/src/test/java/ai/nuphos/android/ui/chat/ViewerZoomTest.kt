package ai.nuphos.android.ui.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class ViewerZoomTest {
    private fun assertNear(expected: Float, actual: Float) = assertEquals(expected, actual, .0001f)

    @Test fun fitShowsALargeImageWholeAndASmallOneAtItsOwnSize() {
        assertNear(.5f, ViewerZoom.fit(800f, 400f, 400f, 600f))
        assertNear(.25f, ViewerZoom.fit(900f, 2400f, 400f, 600f))
        assertNear(1f, ViewerZoom.fit(200f, 100f, 400f, 600f))
        assertNear(1f, ViewerZoom.fit(0f, 100f, 400f, 600f))
    }

    @Test fun plusAndMinusStepByHalfAgain() {
        assertNear(1.5f, ViewerZoom.zoomIn(1f, .5f))
        assertNear(2.25f, ViewerZoom.zoomIn(1.5f, .5f))
        assertNear(1.5f, ViewerZoom.zoomOut(2.25f, .5f))
        assertNear(1f, ViewerZoom.zoomOut(1.2f, .5f))
    }

    @Test fun itNeverGoesPastFitOr800Percent() {
        assertNear(1f, ViewerZoom.zoomOut(1f, .5f))
        assertNear(16f, ViewerZoom.max(.5f))
        assertNear(16f, ViewerZoom.zoomIn(15f, .5f))
        assertFalse(ViewerZoom.canZoomIn(16f, .5f))
        assertTrue(ViewerZoom.canZoomIn(15f, .5f))
        assertNear(1f, ViewerZoom.clamp(.5f, .5f))
        assertNear(8f, ViewerZoom.max(1f))
        assertFalse(ViewerZoom.zoomed(1.005f))
        assertTrue(ViewerZoom.zoomed(1.05f))
    }

    @Test fun theMenuOffersOnlyPresetsCloserThanFit() {
        // Fit at 42%: 50% and up, as levels of the fitted size.
        val levels = ViewerZoom.presets(.42f)
        assertEquals(listOf(50, 100, 200, 400, 800), levels.map { Math.round(it * .42f * 100) })
        // A small image already shows at 100%: only the closer presets.
        assertEquals(listOf(2f, 4f, 8f), ViewerZoom.presets(1f))
    }

    @Test fun aTapGoesToTheImagesOwnPixelsAndAtLeastTwiceFit() {
        assertNear(1f / .42f, ViewerZoom.tapLevel(.42f))
        assertNear(2f, ViewerZoom.tapLevel(.8f))
        assertNear(2f, ViewerZoom.tapLevel(1f))
    }

    @Test fun aWheelNotchZoomsAsFortyPixelsDoOnTheDesktop() {
        assertNear(kotlin.math.exp(-.4f), ViewerZoom.wheel(1f))
        assertNear(kotlin.math.exp(.4f), ViewerZoom.wheel(-3f))
        assertNear(kotlin.math.exp(-.2f), ViewerZoom.wheel(.5f))
    }

    @Test fun thePercentCountsTheImagesOwnPixelsInTheLanguage() {
        assertEquals("42%", ViewerZoom.percent(1f, .42f, Locale.US))
        assertEquals("63%", ViewerZoom.percent(1.5f, .42f, Locale.US))
        assertEquals(100, ViewerZoom.wholePercent(1f / .42f, .42f))
        // French sets the % apart with a no-break space, narrow or not depending on the JDK.
        val french = ViewerZoom.percent(2f, 1f, Locale.FRANCE).replace(Regex("[\\u00A0\\u202F]"), " ")
        assertEquals("200 %", french)
    }
}
