package ai.nuphos.android

import android.graphics.Bitmap
import android.util.Base64
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.ui.chats.ChatIcon
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import kotlin.math.abs

/** A group chat with its own photo shows it in a circle in place of the faces; one without, or with a broken one, keeps the faces. */
@RunWith(AndroidJUnit4::class)
class GroupPhotoFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val faces = listOf(ChatFace("u1", "Alex Kim"), ChatFace("u2", "Mei Tan"))

    @Test fun aGroupPhotoReplacesTheFaces() {
        val magenta = 0xFFE0457B.toInt()
        val bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888).apply { eraseColor(magenta) }
        val photo = ByteArrayOutputStream().use {
            check(bitmap.compress(Bitmap.CompressFormat.WEBP_LOSSLESS, 100, it))
            Base64.encodeToString(it.toByteArray(), Base64.NO_WRAP)
        }
        val icons = mapOf("photo" to photo, "none" to null, "broken" to "AAAA")
        compose.setContent {
            NuphosTheme(darkTheme = false) { Surface(Modifier.fillMaxSize()) {
                Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    for ((name, groupPhoto) in icons) Box(Modifier.testTag(name)) { ChatIcon(faces, "Launch plan", 64.dp, groupPhoto) }
                }
            } }
        }
        compose.waitForIdle()

        for ((name, nodes) in mapOf("photo" to 1, "none" to 0, "broken" to 0)) {
            assertEquals("$name: photo nodes", nodes,
                compose.onAllNodes(hasTestTag("chat-group-photo") and hasAnyAncestor(hasTestTag(name))).fetchSemanticsNodes().size)
        }
        val shown = compose.onNodeWithTag("photo").captureToImage().toPixelMap()
        assertTrue("The photo is not drawn", isMagenta(shown[shown.width / 2, shown.height / 2]))
        assertFalse("The photo is not clipped to a circle", isMagenta(shown[1, 1]))
        for (name in listOf("none", "broken")) {
            val pixels = compose.onNodeWithTag(name).captureToImage().toPixelMap()
            val drawn = (0 until pixels.width).sumOf { x -> (0 until pixels.height).count { y -> isMagenta(pixels[x, y]) } }
            assertEquals("$name shows photo pixels", 0, drawn)
        }
    }

    /** #E0457B by its red and green channels, which no face shares. */
    private fun isMagenta(c: Color) = abs(c.red * 255 - 0xE0) <= 3 && abs(c.green * 255 - 0x45) <= 3
}
