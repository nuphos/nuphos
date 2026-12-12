package ai.nuphos.android.desktop

import androidx.compose.ui.geometry.Offset
import org.junit.Assert.assertEquals
import org.junit.Test

class DesktopViewportTest {
    @Test fun zoomKeepsTheRemotePixelUnderTheFingers() {
        val point=Offset(75f,25f)
        val before=DesktopViewport().remote(point,100f,100f,1000,1000)
        val zoomed=DesktopViewport().transform(point,Offset.Zero,2f,100f,100f)
        assertEquals(2f,zoomed.scale,0.001f)
        assertEquals(before,zoomed.remote(point,100f,100f,1000,1000))
    }
    @Test fun panCannotExposeSpaceOutsideTheDesktop() {
        val zoomed=DesktopViewport().transform(Offset(50f,50f),Offset.Zero,2f,100f,100f)
        val panned=zoomed.transform(Offset.Zero,Offset(-999f,999f),1f,100f,100f)
        assertEquals(Offset(-100f,0f),panned.translation)
        val reset=panned.transform(Offset.Zero,Offset.Zero,0.1f,100f,100f)
        assertEquals(DesktopViewport(),reset)
    }
    @Test fun followRevealsAnOffscreenPointerWithoutExposingOutsideSpace() {
        val zoomed=DesktopViewport(2f,Offset(-50f,-50f))
        assertEquals(zoomed,zoomed.follow(Offset(500f,500f),100f,100f,1000,1000))
        assertEquals(Offset(-100f,-100f),zoomed.follow(Offset(999f,999f),100f,100f,1000,1000).translation)
        assertEquals(Offset.Zero,zoomed.follow(Offset.Zero,100f,100f,1000,1000).translation)
        assertEquals(DesktopViewport(),DesktopViewport().follow(Offset(999f,999f),100f,100f,1000,1000))
    }
}
