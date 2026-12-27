package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosPressIndication
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The switch, dialog, list row and press feedback that replace Material's take their numbers from iOS. */
class NuphosControlDefaultsTest {
    @Test
    fun switchThumbSitsInsetAtEitherEnd() {
        assertEquals(NuphosSwitchDefaults.ThumbInset, NuphosSwitchDefaults.thumbOffset(checked = false))
        val end = NuphosSwitchDefaults.thumbOffset(checked = true) + NuphosSwitchDefaults.ThumbWidth + NuphosSwitchDefaults.ThumbInset
        assertEquals(NuphosSwitchDefaults.TrackWidth, end)
        assertEquals(NuphosSwitchDefaults.TrackHeight, NuphosSwitchDefaults.ThumbHeight + NuphosSwitchDefaults.ThumbInset * 2)
    }

    @Test
    fun switchOffTrackIsStrongerInDarkMode() {
        assertTrue(NuphosSwitchDefaults.offTrackColor(dark = true).alpha > NuphosSwitchDefaults.offTrackColor(dark = false).alpha)
    }

    @Test
    fun listRowIsAtLeastIosRowHeight() {
        assertEquals(44.dp, NuphosListRowDefaults.MinHeight)
    }

    @Test
    fun dialogButtonsMeetTheTouchTarget() {
        assertTrue(NuphosDialogDefaults.ButtonHeight >= 48.dp)
    }

    @Test
    fun pressIndicationComparesByColor() {
        assertEquals(NuphosPressIndication(Color.Black), NuphosPressIndication(Color.Black))
        assertNotEquals(NuphosPressIndication(Color.Black), NuphosPressIndication(Color.White))
    }
}
