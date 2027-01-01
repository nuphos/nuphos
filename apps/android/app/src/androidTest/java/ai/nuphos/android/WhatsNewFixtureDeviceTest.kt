package ai.nuphos.android

import ai.nuphos.android.data.ChangelogEntry
import ai.nuphos.android.session.WhatsNew
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.whatsnew.ChangelogArticlePage
import ai.nuphos.android.ui.whatsnew.WhatsNewPage
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.LocaleList
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Account › What's New over a synthetic changelog, in both themes. */
@RunWith(AndroidJUnit4::class)
class WhatsNewFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val preferences = instrumentation.targetContext.getSharedPreferences("whats-new-fixture", Context.MODE_PRIVATE)
    private var dark by mutableStateOf(false)
    private var visit by mutableStateOf(0)
    private var opened: ChangelogEntry? = null

    @Before fun forget() { preferences.edit().clear().commit() }

    private fun feed(vararg slugs: String) = slugs.joinToString(",", """{"version":1,"entries":[""", "]}") {
        """{"slug":"$it","title":"Update $it","summary":"What changed, on which apps, and how to try it.","date":"2026-12-20","url":"https://nuphos.ai/changelog/$it"}"""
    }

    private fun show(store: WhatsNew) = compose.setContent {
        NuphosTheme(darkTheme = dark) {
            Surface(Modifier.fillMaxSize()) { key(visit) { WhatsNewPage(store, onBack = {}, onOpen = { opened = it }) } }
        }
    }

    @Test fun marksWhatCameAfterTheLastVisitAndThenForgetsIt() {
        preferences.edit().putString("seenSlug", "c").commit()
        val store = WhatsNew(preferences, { "" }, download = { feed("a", "b", "c") })
        show(store)
        compose.waitUntil(5_000) { store.entries != null && !store.unread }
        compose.onAllNodesWithTag("whats-new-row").assertCountEquals(3)
        compose.onAllNodesWithTag("article-unread", useUnmergedTree = true).assertCountEquals(2)
        assertBelowHeader(compose.onAllNodesWithTag("whats-new-row")[0])
        for (theme in listOf(false, true)) {
            dark = theme
            compose.waitForIdle()
            capture(if (theme) "list-dark" else "list-light")
        }
        compose.onAllNodesWithTag("whats-new-row")[1].performClick()
        assertEquals("b", opened?.slug)
        visit++
        compose.onAllNodesWithTag("article-unread", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun triesAgainAfterAFailure() {
        var online = false
        val store = WhatsNew(preferences, { "" }, download = { if (online) feed("a") else throw IOException("offline") })
        show(store)
        compose.waitUntil(5_000) { store.failed }
        compose.onNodeWithTag("whats-new-error").assertIsDisplayed()
        capture("error-light")
        assertFalse(store.unread)
        online = true
        compose.onNodeWithTag("whats-new-error-retry").performClick()
        compose.waitUntil(5_000) { store.entries != null }
        compose.onAllNodesWithTag("whats-new-row").assertCountEquals(1)
        assertTrue(!store.failed)
    }

    @Test fun anArticleStartsUnderTheHeader() {
        compose.setContent {
            NuphosTheme { Surface(Modifier.fillMaxSize()) { ChangelogArticlePage("https://nuphos.ai/changelog/a", onBack = {}) } }
        }
        assertBelowHeader(compose.onNodeWithTag("article-webview"))
    }

    @Test fun opensTheBrowserInTheLanguageOfTheApp() {
        val addresses = mutableListOf<String>()
        var language by mutableStateOf("en")
        compose.setContent {
            val configuration = Configuration(LocalConfiguration.current).apply { setLocales(LocaleList.forLanguageTags(language)) }
            CompositionLocalProvider(LocalConfiguration provides configuration, LocalUriHandler provides object : UriHandler {
                override fun openUri(uri: String) { addresses += uri }
            }) {
                NuphosTheme { Surface(Modifier.fillMaxSize()) { ChangelogArticlePage("https://nuphos.ai/changelog/a", onBack = {}) } }
            }
        }
        for (next in listOf("en", "zh-TW", "fr")) {
            language = next
            compose.waitForIdle()
            compose.onNodeWithTag("article-open-browser").performClick()
        }
        assertEquals(listOf("https://nuphos.ai/changelog/a", "https://nuphos.ai/zh-TW/changelog/a", "https://nuphos.ai/changelog/a"), addresses)
    }

    /** The header floats over the page, so what comes first has to start under its back button. */
    private fun assertBelowHeader(first: SemanticsNodeInteraction) {
        val header = compose.onNodeWithTag("account-page-back").getUnclippedBoundsInRoot()
        val top = first.getUnclippedBoundsInRoot().top
        assertTrue("starts at $top, the header ends at ${header.bottom}", top >= header.bottom)
    }

    /** For review: also in the additional test output CI uploads with the report. */
    private fun capture(name: String) {
        instrumentation.waitForIdleSync()
        val image = instrumentation.uiAutomation.takeScreenshot() ?: error("No screenshot")
        listOfNotNull(instrumentation.targetContext.getExternalFilesDir(null),
            InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File))
            .forEach { dir -> File(dir, "whats-new-$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) } }
        image.recycle()
    }
}
