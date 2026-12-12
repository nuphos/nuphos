package ai.nuphos.android

import android.graphics.Bitmap
import android.graphics.Color
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.NuphosTheme
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.annotation.DelicateCoilApi
import coil3.asImage
import coil3.decode.DataSource
import coil3.intercept.Interceptor
import coil3.request.ImageResult
import coil3.request.SuccessResult
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import java.util.concurrent.CopyOnWriteArrayList

/** `<img>` tags in Markdown show their pictures (#6525). Synthetic Markdown; images are served in memory, not fetched. */
@OptIn(DelicateCoilApi::class)
class MarkdownHtmlImageFixtureDeviceTest {
    private val loaded = CopyOnWriteArrayList<String>()
    private val images = object : ExternalResource() {
        override fun before() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            SingletonImageLoader.setUnsafe(ImageLoader.Builder(context).components {
                add(object : Interceptor {
                    override suspend fun intercept(chain: Interceptor.Chain): ImageResult {
                        loaded += chain.request.data.toString()
                        val bitmap = Bitmap.createBitmap(240, 120, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(90, 140, 220)) }
                        return SuccessResult(bitmap.asImage(), chain.request, DataSource.MEMORY)
                    }
                })
            }.build())
        }
        override fun after() = SingletonImageLoader.reset()
    }
    private val compose = createComposeRule()
    @get:Rule val rules: RuleChain = RuleChain.outerRule(images).around(compose)

    private val a = "https://example.com/assets/a.png"
    private val b = "https://example.com/assets/b.png"

    /** Renders [text], waits until [control] loads, and returns every image URL it asked for. */
    private fun render(text: String, control: String): List<String> {
        compose.setContent { NuphosTheme { MarkdownText(text) } }
        runCatching { compose.waitUntil(5_000) { control in loaded } }
        compose.waitForIdle()
        return loaded.toList()
    }

    @Test fun aTagOnItsOwnLineShowsItsPicture() {
        val requested = render("Tag:\n\n<img src=\"$b\" width=\"260\">\n\nEnd.", control = b)
        assertTrue("The <img> picture was not loaded; images requested: $requested", b in requested)
        compose.onAllNodesWithContentDescription("Image").assertCountEquals(1)
        compose.onAllNodesWithText("<img", substring = true).assertCountEquals(0)
    }

    @Test fun aTagInATableCellShowsItsPicture() {
        val requested = render("| Design | Build |\n|---|---|\n| ![]($a) | <img src=\"$b\" width=\"120\"> |", control = a)
        assertTrue("The <img> picture in the table was not loaded; images requested: $requested", b in requested)
        compose.onAllNodesWithText("<img", substring = true).assertCountEquals(0)
    }

    @Test fun anHttpSourceIsNotLoaded() {
        val requested = render("<img src=\"http://example.com/assets/b.png\">\n\n![]($a)", control = a)
        assertEquals(listOf(a), requested.distinct())
    }

    @Test fun aTagInCodeStaysAsWritten() {
        val requested = render("Use `<img src=\"$b\">` here.\n\n```html\n<img src=\"$b\">\n```\n\n![]($a)", control = a)
        assertEquals(listOf(a), requested.distinct())
        compose.onAllNodesWithText("<img src=\"$b\">", substring = true, useUnmergedTree = true).onFirst().assertExists()
    }

    @Test fun aMarkdownImageStillShows() {
        val requested = render("Before\n\n![]($a)\n\nAfter", control = a)
        assertEquals(listOf(a), requested.distinct())
        compose.onAllNodesWithContentDescription("Image").assertCountEquals(1)
    }
}
