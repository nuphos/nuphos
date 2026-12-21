package ai.nuphos.android.ui.components

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

/** The sheet header takes its numbers from the top bar and the icon button it is drawn with. */
class NuphosSheetHeaderDefaultsTest {
    @Test
    fun headerIsAsTallAndInsetAsTheTopBar() {
        assertEquals(NuphosTopBarDefaults.Height, NuphosSheetHeaderDefaults.Height)
        assertEquals(NuphosTopBarDefaults.HorizontalPadding, NuphosSheetHeaderDefaults.HorizontalPadding)
        assertEquals(56.dp, NuphosSheetHeaderDefaults.Height)
    }

    @Test
    fun buttonsSitSixteenFromTheSheetEdgeLikeIos() {
        val buttonTop = NuphosSheetHeaderDefaults.TopInset + (NuphosSheetHeaderDefaults.Height - NuphosIconButtonDefaults.Size) / 2
        assertEquals(16.dp, buttonTop)
    }

    @Test
    fun textActionIsTheSameGlassAsTheIconButton() {
        assertEquals(NuphosIconButtonDefaults.Size, NuphosSheetHeaderDefaults.TextActionHeight)
        assertEquals(16.dp, NuphosSheetHeaderDefaults.TextActionPadding)
    }
}
