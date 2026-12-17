package ai.nuphos.android.ui.components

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
}
