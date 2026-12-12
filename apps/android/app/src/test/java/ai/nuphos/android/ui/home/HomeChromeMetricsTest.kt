package ai.nuphos.android.ui.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Home chrome follows iOS 26 `HomeView.swift`: grouped glass actions and a floating tab capsule. */
class HomeChromeMetricsTest {
    @Test fun actionsCapsuleHoldsThreeIosFramesPlusPadding() {
        // `LucideIcon(...).frame(width: 36, height: 44)` x 3, wrapped in `.padding(.horizontal, 4)`.
        assertEquals(36, HomeChromeMetrics.ACTION_ITEM_WIDTH)
        assertEquals(44, HomeChromeMetrics.ACTION_ITEM_HEIGHT)
        assertEquals(4, HomeChromeMetrics.ACTIONS_CAPSULE_PADDING)
        val width = 3 * HomeChromeMetrics.ACTION_ITEM_WIDTH + 2 * HomeChromeMetrics.ACTIONS_CAPSULE_PADDING
        assertEquals(116, width)
    }

    @Test fun teamCapsuleMatchesTheActionsCapsuleHeight() {
        assertEquals(HomeChromeMetrics.ACTION_ITEM_HEIGHT, HomeChromeMetrics.TEAM_CAPSULE_HEIGHT)
        assertTrue("Capsules fit the top bar", HomeChromeMetrics.TEAM_CAPSULE_HEIGHT <= HomeChromeMetrics.TOP_BAR_HEIGHT)
        // The 48dp team picker touch target still fits.
        assertTrue(48 <= HomeChromeMetrics.TOP_BAR_HEIGHT)
    }

    @Test fun tabCapsuleIsThreeTabsPlusInset() {
        val tabs = 3
        assertEquals(
            HomeChromeMetrics.TAB_BAR_WIDTH,
            tabs * HomeChromeMetrics.TAB_ITEM_WIDTH + 2 * HomeChromeMetrics.TAB_BAR_PADDING,
        )
        // The selected pill fills the tab: 60 - 2 x 4 = 52dp, as measured on iOS.
        assertEquals(52, HomeChromeMetrics.TAB_BAR_HEIGHT - 2 * HomeChromeMetrics.TAB_BAR_PADDING)
        assertEquals(10, HomeChromeMetrics.TAB_LABEL_SIZE)
        assertEquals(24, HomeChromeMetrics.TAB_ICON_SIZE)
        // Icon, gap and one 12sp line fit inside the pill.
        assertTrue(HomeChromeMetrics.TAB_ICON_SIZE + HomeChromeMetrics.TAB_ICON_LABEL_SPACING + 12 <= 52)
    }
}
