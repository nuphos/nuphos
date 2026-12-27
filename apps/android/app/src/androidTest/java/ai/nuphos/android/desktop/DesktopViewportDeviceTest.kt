package ai.nuphos.android.desktop

import androidx.activity.ComponentActivity
import ai.nuphos.android.R
import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DesktopViewportDeviceTest {
    @get:Rule val compose=createAndroidComposeRule<ComponentActivity>()
    @Test fun h264FrameReachesTheActualTextureView() {
        val session=DesktopSession("synthetic","synthetic","synthetic",CoroutineScope(Dispatchers.Main),{false},unreachable="offline")
        fun set(name:String,value:Any) {
            session.javaClass.declaredMethods.first { it.name==name }.also { it.isAccessible=true }.invoke(session,value)
        }
        set("setWidth",64); set("setHeight",64)
        val decoder=DesktopVideo()
        compose.setContent { DesktopCanvas(session,decoder,true) }
        fun texture(view:android.view.View):android.view.TextureView? {
            if(view is android.view.TextureView) return view
            if(view is android.view.ViewGroup) for(index in 0 until view.childCount) texture(view.getChildAt(index))?.let { return it }
            return null
        }
        var output:android.view.TextureView?=null
        compose.waitUntil(3000) {
            compose.runOnIdle { output=texture(compose.activity.window.decorView) }
            output?.isAvailable==true
        }
        val bytes=InstrumentationRegistry.getInstrumentation().context.assets.open("desktop-red.h264").use { it.readBytes() }
        try {
            decoder.frame(64,64,bytes,0)
            compose.waitUntil(3000) {
                decoder.drain()
                var red=false
                compose.runOnIdle {
                    val bitmap=output?.bitmap
                    if(bitmap!=null) {
                        val pixel=bitmap.getPixel(bitmap.width/2,bitmap.height/2)
                        red=android.graphics.Color.red(pixel)>180 && android.graphics.Color.green(pixel)<80 && android.graphics.Color.blue(pixel)<80
                        bitmap.recycle()
                    }
                }
                red
            }
        } finally { decoder.close() }
    }
    @Test fun trackpadEmitsClicksScrollAndReleasesDraggedButtons() {
        val session=DesktopSession("synthetic","synthetic","synthetic",CoroutineScope(Dispatchers.Main),{true},unreachable="offline")
        val packets=java.util.concurrent.CopyOnWriteArrayList<String>()
        val socket=object: okhttp3.WebSocket {
            override fun request()=okhttp3.Request.Builder().url("http://127.0.0.1").build()
            override fun queueSize()=0L
            override fun send(text:String):Boolean { packets.add(text); return true }
            override fun send(bytes:okio.ByteString)=false
            override fun close(code:Int,reason:String?)=true
            override fun cancel()=Unit
        }
        fun set(name:String,value:Any) {
            session.javaClass.declaredMethods.first { it.name==name }.also { it.isAccessible=true }.invoke(session,value)
        }
        set("setWidth",1000); set("setHeight",1000); set("setControlling",true); set("setPhase",DesktopSession.Phase.Live)
        session.javaClass.getDeclaredField("socket").also { it.isAccessible=true }.set(session,socket)
        session.pointer(500f,500f,0)
        compose.setContent { DesktopTrackpad(session) }
        val pad=compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_trackpad))
        fun masks()=packets.mapNotNull { value ->
            runCatching { android.util.Base64.decode(value,android.util.Base64.DEFAULT) }.getOrNull()
                ?.takeIf { it.size==6 && it[0].toInt()==5 }?.get(1)?.toInt()
        }
        packets.clear()
        pad.performTouchInput { click(center) }
        compose.runOnIdle { assertEquals(listOf(1,0),masks()); packets.clear() }
        pad.performTouchInput {
            down(0,center-Offset(20f,0f)); down(1,center+Offset(20f,0f))
            up(1); up(0)
        }
        compose.runOnIdle { assertEquals(listOf(4,0),masks()); packets.clear() }
        pad.performTouchInput {
            down(0,center-Offset(20f,0f)); down(1,center+Offset(20f,0f))
            moveTo(0,center+Offset(-20f,48f)); moveTo(1,center+Offset(20f,48f))
            advanceEventTime(100); up(1); up(0)
        }
        compose.runOnIdle {
            org.junit.Assert.assertTrue("Wheel down/up pairs reach the transport",masks().contains(8))
            org.junit.Assert.assertTrue("Scrolling does not click",masks().none { it==1 || it==4 })
            assertEquals(0,masks().last()); packets.clear()
        }
        pad.performTouchInput {
            down(0,center); advanceEventTime(500); moveBy(Offset(20f,0f)); up()
        }
        compose.runOnIdle { assertEquals(listOf(1,0),masks()); packets.clear() }
        pad.performTouchInput {
            down(0,center-Offset(20f,0f)); down(1,center+Offset(20f,0f))
            moveTo(0,center+Offset(-20f,48f)); moveTo(1,center+Offset(20f,48f))
            up(1); up(0)
        }
        var wheelAtLift=0
        compose.runOnIdle { wheelAtLift=masks().count { it==8 } }
        compose.waitUntil(1500) { masks().count { it==8 }>wheelAtLift }
        compose.runOnIdle { session.control(false) }
        compose.waitForIdle()
        val stopped=masks().count { it==8 }
        Thread.sleep(150)
        compose.runOnIdle {
            assertEquals("Handback stops pending scroll momentum",stopped,masks().count { it==8 })
            packets.clear()
        }
        pad.performTouchInput { click(center) }
        compose.runOnIdle { org.junit.Assert.assertTrue("Watching emits no input",masks().all { it==0 }) }
    }
    @Test fun trackpadMovesRelativelyAndIgnoresFingerCountChanges() {
        val session=DesktopSession("synthetic","synthetic","synthetic",CoroutineScope(Dispatchers.Main),{false},unreachable="offline")
        fun set(name:String,value:Any) {
            session.javaClass.declaredMethods.first { it.name==name }.also { it.isAccessible=true }.invoke(session,value)
        }
        set("setWidth",1000); set("setHeight",1000); set("setControlling",true)
        set("setPhase",DesktopSession.Phase.Live)
        session.pointer(500f,500f,0)
        val scale = androidx.compose.runtime.mutableFloatStateOf(1f)
        compose.setContent { DesktopTrackpad(session,scale.floatValue) }
        val pad=compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_trackpad))
        pad.performTouchInput {
            down(0,center)
            moveBy(Offset(32f,0f))
            up()
        }
        compose.runOnIdle {
            assertEquals(625f,session.pointerLocation.x,5f)
            assertEquals(500f,session.pointerLocation.y,1f)
        }
        compose.runOnIdle { scale.floatValue=2f; session.pointer(500f,500f,0) }
        pad.performTouchInput { down(0,center); moveBy(Offset(32f,0f)); up() }
        compose.runOnIdle { assertEquals("2x zoom halves relative movement",562.5f,session.pointerLocation.x,3f) }
        compose.runOnIdle { scale.floatValue=4f; session.pointer(500f,500f,0) }
        pad.performTouchInput { down(0,center); moveBy(Offset(32f,0f)); up() }
        compose.runOnIdle { assertEquals("4x zoom quarters relative movement",531.25f,session.pointerLocation.x,3f) }
        pad.performTouchInput {
            down(0,center+Offset(-30f,0f)); down(1,center+Offset(30f,0f))
            moveTo(0,center+Offset(-30f,48f)); moveTo(1,center+Offset(30f,48f))
            up(1); up(0)
        }
        compose.runOnIdle {
            assertEquals("Scrolling never moves the cursor",531.25f,session.pointerLocation.x,5f)
            assertEquals(500f,session.pointerLocation.y,1f)
            set("setControlling",false)
        }
        pad.performTouchInput { swipe(center,center+Offset(-60f,0f)) }
        compose.runOnIdle { assertEquals("Watching cannot move the cursor",531.25f,session.pointerLocation.x,5f) }
    }
    @Test fun twoFingersZoomTheRealDesktopCanvasWhileWatching() {
        val session=DesktopSession("synthetic","synthetic","synthetic",CoroutineScope(Dispatchers.Main),{false},unreachable="offline")
        fun set(name:String,value:Any) {
            session.javaClass.declaredMethods.first { it.name==name }.also { it.isAccessible=true }.invoke(session,value)
        }
        set("setWidth",1000); set("setHeight",1000); set("setControlling",true)
        set("setPicture",IntArray(1000000) { i -> if((i%1000/100+i/1000/100)%2==0) 0xff406080.toInt() else 0xffc0d0e0.toInt() })
        val decoder=DesktopVideo()
        compose.setContent { DesktopCanvas(session,decoder,false) }
        fun capture(name:String) {
            val bitmap=compose.onRoot().captureToImage().asAndroidBitmap()
            val dir=InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null)!!
            File(dir,name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG,100,it) }
        }
        capture("viewport-before.png")
        val canvas=compose.onNode(hasStateDescription("100%"))
        canvas.performTouchInput {
            val c=center
            down(0,c+Offset(-30f,0f)); down(1,c+Offset(30f,0f))
            moveTo(0,c+Offset(-90f,0f)); moveTo(1,c+Offset(90f,0f))
            up(0); up(1)
        }
        compose.waitForIdle()
        compose.onNode(SemanticsMatcher("viewport zoomed") {
            val value=it.config.getOrNull(SemanticsProperties.StateDescription)
            value!=null && value.removeSuffix("%").toIntOrNull()?.let { percent -> percent>100 }==true
        }).assertExists()
        val zoomed=compose.onNode(SemanticsMatcher("zoomed canvas") {
            it.config.getOrNull(SemanticsProperties.StateDescription)?.let { value -> value!="100%" }==true
        })
        zoomed.performTouchInput { click(center) }
        capture("viewport-zoomed.png")
        compose.runOnIdle {
            assertEquals("A center click stays centered after zoom",500f,session.pointerLocation.x,20f)
            assertEquals("A center click stays centered after zoom",500f,session.pointerLocation.y,20f)
        }
        compose.runOnIdle { session.pointer(999f,999f,0) }
        compose.waitForIdle()
        capture("viewport-follow.png")
        zoomed.performTouchInput { click(center) }
        compose.runOnIdle {
            org.junit.Assert.assertTrue("Following reveals the bottom-right desktop",session.pointerLocation.x>700f)
            org.junit.Assert.assertTrue("Following reveals the bottom-right desktop",session.pointerLocation.y>700f)
        }
    }
}
