package ai.nuphos.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.Base64
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalView
import androidx.activity.compose.LocalActivity
import androidx.core.view.WindowCompat
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.junit4.StateRestorationTester
import ai.nuphos.android.ui.chat.MessageImages
import ai.nuphos.android.ui.chat.UserMessageBubble
import ai.nuphos.android.ui.components.rememberAttachmentRefs
import ai.nuphos.android.ui.chat.MessageImageDecoder
import ai.nuphos.android.ui.chat.MessageImagePager
import ai.nuphos.android.ui.chat.ImageExports
import ai.nuphos.android.ui.chat.ViewerBar
import ai.nuphos.android.ui.chat.ViewerOpeners
import ai.nuphos.android.ui.chat.ViewerPlace
import ai.nuphos.android.ui.chat.ViewerZoomState
import ai.nuphos.android.ui.chat.rememberImageExport
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.io.ByteArrayOutputStream

/** Synthetic images only, no account, filesystem or network access. */
class MessageImagesFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private fun image(label: String, width: Int = 900, height: Int = 600): String {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).apply {
            drawColor(Color.rgb(30, 65, 110))
            val paint = Paint().apply { color = Color.WHITE; textSize = 50f }
            drawText("SYNTHETIC IMAGE $label", 30f, 90f, paint)
            paint.color = Color.CYAN
            drawRect(80f, 150f, width - 80f, height - 80f, paint)
        }
        val bytes = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        bitmap.recycle()
        return "data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
    private fun screenshot(name: String) {
        compose.mainClock.advanceTimeBy(1000)
        compose.waitForIdle()
        android.os.SystemClock.sleep(400) // Wait for the platform dialog transition, outside Compose clock.
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        val bitmap = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
        java.io.File(instrumentation.targetContext.cacheDir, "$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }
    private fun ready(index: Int = 1, count: Int = 5) {
        compose.waitUntil(5000) { compose.onAllNodesWithText("Loading image").fetchSemanticsNodes().isEmpty() }
        // Shown in the bar, or read out by the file button where the name takes the room.
        compose.onNode(hasText("$index / $count") or hasStateDescription("$index / $count")).assertIsDisplayed()
    }
    private fun page(index: Int, count: Int = 5) = compose.onNode(hasContentDescription("Image $index of $count") and SemanticsMatcher.keyIsDefined(SemanticsProperties.StateDescription))
    /** The zoom the page reads out, in whole percent of the image's own pixels. */
    private fun percent(index: Int, count: Int = 5): Int =
        page(index, count).fetchSemanticsNode().config[SemanticsProperties.StateDescription].removeSuffix(" percent zoom").toInt()
    /** Within a percent: the levels are exact, but each reading is rounded. */
    private fun near(expected: Double, actual: Int) = assertTrue("$actual% is not about $expected%", kotlin.math.abs(expected - actual) <= 1.0)
    private fun menuShows(label: String) = compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
    /** A control in the viewer's bar, by the label it reads out. */
    private fun bar(label: String) = compose.onNode(hasContentDescription(label) and hasAnyAncestor(hasTestTag("viewer-bar")))
    private fun inBar(label: String) = compose.onAllNodes(hasContentDescription(label) and hasAnyAncestor(hasTestTag("viewer-bar"))).fetchSemanticsNodes().isNotEmpty()
    /** + sits in the bar when it is wide enough, and at the top of the % menu on a phone held upright. */
    private fun zoomIn() {
        if (inBar("Zoom in")) return bar("Zoom in").performClick().let { }
        if (!menuShows("Zoom in")) bar("Zoom level").performClick()
        compose.onNodeWithText("Zoom in").performClick()
    }
    private fun fit() {
        if (!menuShows("Zoom to fit")) bar("Zoom level").performClick()
        compose.onNodeWithText("Zoom to fit").performClick()
    }
    private fun ctrl(code: Int) {
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        val meta = android.view.KeyEvent.META_CTRL_ON or android.view.KeyEvent.META_CTRL_LEFT_ON
        instrumentation.sendKeySync(android.view.KeyEvent(0, 0, android.view.KeyEvent.ACTION_DOWN, code, 0, meta))
        instrumentation.sendKeySync(android.view.KeyEvent(0, 0, android.view.KeyEvent.ACTION_UP, code, 0, meta))
        compose.waitForIdle()
    }
    private fun key(code: Int) {
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(code)
        compose.waitForIdle()
    }

    @Test fun thumbnailOpensAllImagesZoomPanResetSwipeAndClose() {
        val images = (1..5).map { image(it.toString()) }
        compose.setContent { NuphosTheme {
            val view = LocalView.current
            val activity = requireNotNull(LocalActivity.current)
            SideEffect { WindowCompat.getInsetsController(activity.window, view).apply {
                isAppearanceLightStatusBars = true
                isAppearanceLightNavigationBars = true
            } }
            Surface(Modifier.fillMaxSize()) { Column { MessageImages(images, "synthetic") } }
        } }
        screenshot("synthetic-thumbnails-light")
        compose.onNodeWithContentDescription("Image 1 of 5").performClick()
        ready()
        // At fit the image lies wholly above the bar, which never covers it.
        assertTrue(page(1).getBoundsInRoot().bottom <= compose.onNodeWithTag("viewer-bar").getBoundsInRoot().top)
        screenshot("synthetic-image-fullscreen")
        // Fit shows the 900 px image whole, so a phone shows it at less than its own pixels.
        val fit = percent(1)
        assertTrue(fit < 100)
        // One tap on the image goes to its own pixels, or twice fit if that is closer.
        page(1).performTouchInput { click(center) }
        near(maxOf(100.0, fit * 2.0), percent(1))
        screenshot("synthetic-image-zoom")
        page(1).performTouchInput { swipeLeft() }
        compose.onNodeWithText("1 / 5").assertIsDisplayed()
        fit()
        assertEquals(fit, percent(1))
        page(1).performTouchInput { swipeLeft() }
        ready(2)
        bar("Previous").performClick()
        ready(1)
        bar("Previous").performClick()
        ready(5)
        screenshot("synthetic-image-fifth")
        bar("Next").performClick()
        ready(1)
        bar("Close").performClick()
        compose.onNodeWithText("1 / 5").assertDoesNotExist()
    }

    /** Sends two fingers through the system's input path, spreading them apart across the node's center. */
    private fun fingerPinch(node: androidx.compose.ui.semantics.SemanticsNode) {
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        val y = node.positionOnScreen.y + node.size.height / 2f
        val centerX = node.positionOnScreen.x + node.size.width / 2f
        val start = android.os.SystemClock.uptimeMillis()
        var time = start
        fun send(action: Int, spread: Float, pointers: Int) {
            val properties = Array(pointers) { android.view.MotionEvent.PointerProperties().apply { id = it; toolType = android.view.MotionEvent.TOOL_TYPE_FINGER } }
            val coordinates = Array(pointers) { android.view.MotionEvent.PointerCoords().apply { x = centerX + (if (it == 0) -spread else spread); this.y = y; pressure = 1f; size = 1f } }
            val event = android.view.MotionEvent.obtain(start, time, action, pointers, properties, coordinates, 0, 0, 1f, 1f, 0, 0, android.view.InputDevice.SOURCE_TOUCHSCREEN, 0)
            instrumentation.sendPointerSync(event)
            event.recycle()
            time += 16
        }
        val second = 1 shl android.view.MotionEvent.ACTION_POINTER_INDEX_SHIFT
        send(android.view.MotionEvent.ACTION_DOWN, 40f, 1)
        send(android.view.MotionEvent.ACTION_POINTER_DOWN or second, 40f, 2)
        for (step in 1..12) send(android.view.MotionEvent.ACTION_MOVE, 40f + step * 15f, 2)
        send(android.view.MotionEvent.ACTION_POINTER_UP or second, 220f, 2)
        send(android.view.MotionEvent.ACTION_UP, 220f, 1)
    }

    @Test fun aChipOpensAnImageBehindTheFourthThumbnail() {
        val images = (1..5).map { image(it.toString()) }
        compose.setContent { NuphosTheme { Surface(Modifier.fillMaxSize()) { Column {
            val refs = rememberAttachmentRefs((1..5).map { "$it.png" }, "See [Image #5]")
            UserMessageBubble("See [Image #5]", selectable = false, refs = refs)
            MessageImages(images, "synthetic-chip", refs = refs)
        } } } }
        compose.onNodeWithTag("attachment-chip", useUnmergedTree = true).performClick()
        ready(index = 5)
    }

    @Test fun pinchZoomAndSystemBack() {
        val visible = mutableStateOf(true)
        val images = listOf(image("PINCH"))
        compose.setContent { NuphosTheme {
            if (visible.value) MessageImagePager(images, 0, onDismiss = { visible.value = false })
            else Text("Viewer dismissed")
        } }
        ready(1, 1)
        val fit = percent(1, 1)
        fingerPinch(page(1, 1).fetchSemanticsNode())
        compose.waitUntil(5_000) {
            val zoom = page(1, 1).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)
            zoom != null && zoom.removeSuffix(" percent zoom").toInt() > fit
        }
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        compose.onNodeWithText("Viewer dismissed").assertIsDisplayed()
    }

    @Test fun escapeClosesTheViewer() {
        val visible = mutableStateOf(true)
        compose.setContent { NuphosTheme {
            if (visible.value) MessageImagePager(listOf(image("ESC")), 0, onDismiss = { visible.value = false })
            else Text("Viewer dismissed")
        } }
        ready(1, 1)
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_ESCAPE)
        compose.onNodeWithText("Viewer dismissed").assertIsDisplayed()
    }

    /**
     * Back while the viewer still waits to learn where its image lands, to grow it out of its thumbnail,
     * stops the opening and still dismisses it.
     */
    @Test fun backWhileTheImageWaitsToGrowStillDismisses() {
        val visible = mutableStateOf(true)
        // Its thumbnail is on screen, but the image never decodes, so where it would land stays unknown.
        val openers = ViewerOpeners().apply { place(0, Rect(0f, 0f, 240f, 160f)) }
        compose.mainClock.autoAdvance = false
        compose.setContent { NuphosTheme {
            if (visible.value) MessageImagePager(listOf(image("WAIT")), 0, loader = { _, _ -> kotlinx.coroutines.awaitCancellation() },
                openers = openers, onDismiss = { visible.value = false })
            else Text("Viewer dismissed")
        } }
        android.os.SystemClock.sleep(500) // The dialog's window takes focus, outside the Compose clock.
        compose.mainClock.advanceTimeBy(100)
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        // Past the end of the wait, which used to restart the opening and strand the close.
        compose.mainClock.advanceTimeBy(1_000)
        compose.mainClock.autoAdvance = true
        compose.onNodeWithText("Viewer dismissed").assertIsDisplayed()
    }

    /**
     * From a 320dp phone down into a split screen, every control the bar keeps sits wholly inside it,
     * one beside the next; a 320dp phone keeps the zoom, and a set its previous and next.
     */
    @Test fun theBarKeepsItsControlsInsideOnNarrowScreens() {
        val screen = mutableStateOf(320)
        val count = mutableStateOf(5)
        compose.setContent { NuphosTheme { Box(Modifier.width(screen.value.dp)) {
            val scope = rememberCoroutineScope()
            val zoom = remember { ViewerZoomState(scope) }
            ViewerBar(ViewerPlace(0, count.value, "synthetic-chart-with-a-long-name.png"), zoom,
                rememberImageExport(image("BAR"), ImageExports::writeInline), onPrevious = {}, onNext = {}, onClose = {})
        } } }
        for (images in listOf(5, 1)) for (width in 320 downTo 240 step 4) {
            compose.runOnIdle { count.value = images; screen.value = width }
            compose.waitForIdle()
            val bar = compose.onNodeWithTag("viewer-bar").fetchSemanticsNode().boundsInRoot
            val controls = compose.onAllNodes(hasClickAction() and hasAnyAncestor(hasTestTag("viewer-bar")))
                .fetchSemanticsNodes().map { it.boundsInRoot }.sortedBy { it.left }
            val at = "$images images on a ${width}dp screen"
            assertTrue("$at: no controls", controls.size >= 3)
            controls.forEach { assertTrue("$at: $it is outside $bar", it.left >= bar.left - 1 && it.right <= bar.right + 1) }
            controls.zipWithNext { a, b -> assertTrue("$at: $a overlaps $b", a.right <= b.left + 1) }
            bar("Close").assertExists()
            if (width >= 288) {
                bar("Zoom level").assertExists()
                if (images > 1) { bar("Previous").assertExists(); bar("Next").assertExists() }
            }
        }
    }

    @Test fun aTapBesideTheImageClosesTheViewer() {
        val visible = mutableStateOf(true)
        compose.setContent { NuphosTheme {
            if (visible.value) MessageImagePager(listOf(image("BESIDE")), 0, onDismiss = { visible.value = false })
            else Text("Viewer dismissed")
        } }
        ready(1, 1)
        // The wide image sits in the middle of its space, so the top of it is empty.
        page(1, 1).performTouchInput { click(Offset(centerX, 8f)) }
        compose.onNodeWithText("Viewer dismissed").assertIsDisplayed()
    }

    @Test fun theBarStepsTheZoomAndFitsAgain() {
        compose.setContent { NuphosTheme { MessageImagePager(listOf(image("ZOOM")), 0, onDismiss = {}) } }
        ready(1, 1)
        val fit = percent(1, 1)
        // The bar reads the same zoom as the image, in the image's own pixels.
        bar("Zoom level").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "$fit%"))
        zoomIn()
        near(fit * 1.5, percent(1, 1))
        zoomIn()
        near(fit * 2.25, percent(1, 1))
        bar("Zoom level").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "${percent(1, 1)}%"))
        screenshot("synthetic-image-bar-zoom")
        fit()
        assertEquals(fit, percent(1, 1))
        // A preset from the % menu.
        bar("Zoom level").performClick()
        compose.onNodeWithText("100%").performClick()
        assertEquals(100, percent(1, 1))
    }

    @Test fun keysZoomFitStepAndToggle() {
        compose.setContent { NuphosTheme { MessageImagePager(listOf(image("KEYS"), image("KEYS 2")), 0, onDismiss = {}) } }
        ready(1, 2)
        val fit = percent(1, 2)
        ctrl(android.view.KeyEvent.KEYCODE_EQUALS)
        near(fit * 1.5, percent(1, 2))
        ctrl(android.view.KeyEvent.KEYCODE_0)
        assertEquals(fit, percent(1, 2))
        key(android.view.KeyEvent.KEYCODE_DPAD_RIGHT)
        ready(2, 2)
        key(android.view.KeyEvent.KEYCODE_ENTER)
        near(maxOf(100.0, fit * 2.0), percent(2, 2))
        ctrl(android.view.KeyEvent.KEYCODE_MINUS)
        assertTrue(percent(2, 2) < maxOf(100, fit * 2))
    }

    @Test fun theFileNameOpensShareSaveAndCopy() {
        val images = listOf(image("NAMED"), image("UNNAMED"))
        compose.setContent { NuphosTheme { MessageImagePager(images, 0, names = listOf("synthetic-chart.png", null), onDismiss = {}) } }
        ready(1, 2)
        // The name shows in the bar at every width; on a phone held upright the count gives way to it.
        compose.onNode(hasText("synthetic-chart.png") and hasClickAction() and hasAnyAncestor(hasTestTag("viewer-bar"))).assertIsDisplayed().performClick()
        compose.onAllNodesWithText("synthetic-chart.png", useUnmergedTree = true).onFirst().assertExists()
        // Share has a button of its own in a wide bar, and sits in this menu otherwise.
        if (!inBar("Share image")) compose.onNodeWithText("Share image").assertIsDisplayed()
        compose.onNodeWithText("Save image").assertIsDisplayed()
        compose.onNodeWithText("Copy file name").assertIsDisplayed()
        screenshot("synthetic-image-file-menu")
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        compose.onNodeWithText("Copy file name").assertDoesNotExist()
        bar("Next").performClick()
        ready(2, 2)
        compose.onNodeWithText("synthetic-chart.png", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test fun malformedUnsupportedAndEmptyImagesRemainDismissible() {
        val dark = mutableStateOf(false)
        compose.setContent { NuphosTheme(darkTheme = dark.value) { MessageImagePager(listOf("https://example.invalid/private.png"), 0, onDismiss = {}) } }
        compose.waitUntil(5000) { compose.onAllNodesWithText("Image unavailable").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Image unavailable").assertIsDisplayed()
        screenshot("synthetic-image-unavailable-light")
        compose.runOnIdle { dark.value = true }
        screenshot("synthetic-image-unavailable-dark")
        bar("Close").assertHasClickAction()
    }

    @Test fun noImagesHasClearCloseAction() {
        compose.setContent { NuphosTheme { MessageImagePager(emptyList(), 0, onDismiss = {}) } }
        compose.onNodeWithText("No images").assertIsDisplayed()
        compose.onNodeWithText("Close").assertHasClickAction()
    }

    @Test fun selectedPageSurvivesSavedStateRestoreInDarkTheme() {
        val restoration = StateRestorationTester(compose)
        val images = (1..5).map { image(it.toString()) }
        restoration.setContent { NuphosTheme(darkTheme = true) { Surface(Modifier.fillMaxSize()) { Column { MessageImages(images, "restore") } } } }
        screenshot("synthetic-thumbnails-dark")
        compose.onNodeWithContentDescription("Image 3 of 5").performClick()
        ready(3)
        restoration.emulateSavedInstanceStateRestore()
        ready(3)
        screenshot("synthetic-image-dark-restored")
        page(3).performTouchInput { click(center) }
        screenshot("synthetic-image-dark-zoom")
        fit()
        bar("Next").performClick()
        ready(4)
        bar("Close").performClick()
    }

    @Test fun decoderRejectsPixelBombAndSniffedUnsupportedFormat() {
        // A PNG with an oversized IHDR must be rejected before raster decoding.
        val png = Base64.decode(image("HEADER").substringAfter(','), Base64.DEFAULT)
        java.nio.ByteBuffer.wrap(png).putInt(16, 8000).putInt(20, 8000)
        val crc = java.util.zip.CRC32().apply { update(png, 12, 17) }.value.toInt()
        java.nio.ByteBuffer.wrap(png).putInt(29, crc)
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeByteArray(png, 0, png.size, bounds)
        assertEquals(8000, bounds.outWidth)
        assertEquals(8000, bounds.outHeight)
        assertNull(MessageImageDecoder.decode("data:image/png;base64," + Base64.encodeToString(png, Base64.NO_WRAP), 2048))
        // A valid 2x2 24-bit BMP falsely declared as PNG must not be decoded.
        val bmp = java.nio.ByteBuffer.allocate(70).order(java.nio.ByteOrder.LITTLE_ENDIAN).apply {
            put('B'.code.toByte()); put('M'.code.toByte()); putInt(70); putInt(0); putInt(54)
            putInt(40); putInt(2); putInt(2); putShort(1); putShort(24); putInt(0); putInt(16)
            putInt(0); putInt(0); putInt(0); putInt(0)
        }.array()
        android.graphics.BitmapFactory.decodeByteArray(bmp, 0, bmp.size, bounds)
        assertEquals("image/bmp", bounds.outMimeType)
        assertNull(MessageImageDecoder.decode("data:image/png;base64," + Base64.encodeToString(bmp, Base64.NO_WRAP), 2048))
        assertNull(MessageImageDecoder.decode("data:image/png;base64,非ASCII", 2048))
    }

    @Test fun decoderRejectsExternalMalformedAndOversizedDataAndSamplesLargeBitmap() {
        assertNull(MessageImageDecoder.decode("https://example.invalid/image.png", 2048))
        assertNull(MessageImageDecoder.decode("data:text/plain;base64,YQ==", 2048))
        assertNull(MessageImageDecoder.decode("data:image/png;base64,broken", 2048))
        assertNull(MessageImageDecoder.decode("data:image/png;base64," + "A".repeat(16 * 1024 * 1024), 2048))
        val bitmap = requireNotNull(MessageImageDecoder.decode(image("LARGE", 4096, 2048), 2048))
        assertTrue(bitmap.width <= 2048 && bitmap.height <= 2048)
    }
}
