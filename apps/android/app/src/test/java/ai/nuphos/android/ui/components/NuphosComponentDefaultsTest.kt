package ai.nuphos.android.ui.components

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertEquals
import org.junit.Test

/** The numbers the shared components take from iOS (`DesignPrimaryButtonStyle` and the login fields). */
class NuphosComponentDefaultsTest {
    @Test
    fun buttonMatchesIosPrimaryButtonStyle() {
        assertEquals(48.dp, NuphosButtonDefaults.MinHeight)
        assertEquals(0.97f, NuphosButtonDefaults.PressedScale)
        assertEquals(16.sp, NuphosButtonDefaults.TextStyle.fontSize)
        assertEquals(androidx.compose.ui.text.font.FontWeight.Medium, NuphosButtonDefaults.TextStyle.fontWeight)
    }

    @Test
    fun buttonShrinksOnlyWhilePressedAndEnabled() {
        assertEquals(0.97f, NuphosButtonDefaults.scaleFor(pressed = true, enabled = true))
        assertEquals(1f, NuphosButtonDefaults.scaleFor(pressed = false, enabled = true))
        assertEquals(1f, NuphosButtonDefaults.scaleFor(pressed = true, enabled = false))
    }

    @Test
    fun iconButtonDimsOnlyWhilePressedAndEnabled() {
        assertEquals(44.dp, NuphosIconButtonDefaults.Size)
        assertEquals(48.dp, NuphosIconButtonDefaults.TouchTarget)
        assertEquals(16.dp, NuphosIconButtonDefaults.IconSize)
        assertEquals(0.4f, NuphosIconButtonDefaults.DisabledIconAlpha)
        assertEquals(0.5f, NuphosIconButtonDefaults.alphaFor(pressed = true, enabled = true))
        assertEquals(1f, NuphosIconButtonDefaults.alphaFor(pressed = false, enabled = true))
        assertEquals(1f, NuphosIconButtonDefaults.alphaFor(pressed = true, enabled = false))
    }

    @Test
    fun textFieldMatchesIosLoginFields() {
        assertEquals(52.dp, NuphosTextFieldDefaults.MinHeight)
        assertEquals(16.dp, NuphosTextFieldDefaults.HorizontalPadding)
        assertEquals(8.dp, NuphosTextFieldDefaults.LabelSpacing)
        assertEquals(17.sp, NuphosTextFieldDefaults.TextStyle.fontSize)
        assertEquals(15.sp, NuphosTextFieldDefaults.LabelStyle.fontSize)
    }

    @Test
    fun topBarKeepsItsCircleSixteenFromTheEdgeAndFitsAButton() {
        assertEquals(56.dp, NuphosTopBarDefaults.Height)
        assertEquals(14.dp, NuphosTopBarDefaults.HorizontalPadding)
    }

    @Test
    fun topBarTitleKeepsTheWiderSideAndAGapFreeOnBothEnds() {
        assertEquals(8.dp, NuphosTopBarDefaults.TitleGap)
        // One 48 button each side and an 8 gap: the title keeps 56 each side of a 360 bar.
        assertEquals(248, NuphosTopBarDefaults.titleMaxWidth(360, 48, 48, 8))
        // No back button, one action: still centred, so the same room.
        assertEquals(248, NuphosTopBarDefaults.titleMaxWidth(360, 0, 48, 8))
        // Two actions (96): the title shrinks to stay clear of them and stays centred.
        assertEquals(152, NuphosTopBarDefaults.titleMaxWidth(360, 48, 96, 8))
        // No buttons at all: the whole bar.
        assertEquals(360, NuphosTopBarDefaults.titleMaxWidth(360, 0, 0, 8))
        // Never negative, even when the buttons are wider than the bar.
        assertEquals(0, NuphosTopBarDefaults.titleMaxWidth(100, 48, 96, 8))
    }

    @Test
    fun anUncentredTopBarTitleTakesWhatTheSidesLeave() {
        // A back button and two actions (48 and 96) with an 8 gap next to each: 360 - 48 - 96 - 16.
        assertEquals(200, NuphosTopBarDefaults.titleMaxWidthBetween(360, 48, 96, 8))
        // No back button: no gap on that side, so the title starts at the bar's edge.
        assertEquals(256, NuphosTopBarDefaults.titleMaxWidthBetween(360, 0, 96, 8))
        // No buttons at all: the whole bar.
        assertEquals(360, NuphosTopBarDefaults.titleMaxWidthBetween(360, 0, 0, 8))
        // Never negative.
        assertEquals(0, NuphosTopBarDefaults.titleMaxWidthBetween(100, 48, 96, 8))
    }

    @Test
    fun menuMatchesIosMenuRows() {
        assertEquals(44.dp, NuphosMenuDefaults.RowMinHeight)
        assertEquals(200.dp, NuphosMenuDefaults.MinWidth)
        assertEquals(280.dp, NuphosMenuDefaults.MaxWidth)
        assertEquals(0.08f, NuphosMenuDefaults.WashAlpha)
    }

    // A 1000x2000 window; the popup is a 200x100 menu inside a 10 inset, so 220x120. Gap 4, margin 8.
    private fun place(anchor: IntRect, ltr: Boolean = true) =
        NuphosMenuDefaults.position(anchor, IntSize(1000, 2000), IntSize(220, 120), inset = 10, gap = 4, margin = 8, ltr = ltr)

    @Test
    fun menuHangsBelowTheAnchorFromItsStartEdge() {
        // Menu at x = 100, y = 148 + 4; the window is 10 further out each way.
        assertEquals(IntOffset(90, 142), place(IntRect(100, 100, 148, 148)))
    }

    @Test
    fun menuFlipsToTheAnchorsEndEdgeWhenItWouldLeaveTheScreen() {
        // Start edge 900 + 200 wide is past 992, so the menu ends at the anchor's end (948): x = 748.
        assertEquals(IntOffset(738, 142), place(IntRect(900, 100, 948, 148)))
    }

    @Test
    fun menuFlipsAboveTheAnchorWhenThereIsNoRoomBelow() {
        // Anchor bottom 1960: below would end at 2084, so it sits above: 1912 - 4 - 100 = 1808.
        assertEquals(IntOffset(90, 1798), place(IntRect(100, 1912, 148, 1960)))
    }

    @Test
    fun menuStaysInsideTheMarginWhenItFitsNowhere() {
        // Anchor at the far end and top: clamped to margin 8 from the edges.
        val p = place(IntRect(-50, -20, -2, 28))
        assertEquals(8 - 10, p.x)
    }

    @Test
    fun menuMirrorsInARightToLeftLayout() {
        // RTL: the menu's right edge lines up with the anchor's right edge (548): x = 348.
        assertEquals(IntOffset(338, 142), place(IntRect(500, 100, 548, 148), ltr = false))
    }
}
