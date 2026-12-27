package ai.nuphos.android

import ai.nuphos.android.session.WhatsNew
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.whatsnew.ChangelogArticlePage
import ai.nuphos.android.ui.whatsnew.WhatsNewPage
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.IOException
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** Screenshots only: the live article page and the failed list, in the system theme. */
@RunWith(AndroidJUnit4::class)
class WhatsNewShotsTmpTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val theme = InstrumentationRegistry.getArguments().getString("theme") ?: "light"
    private lateinit var scenario: ActivityScenario<ComponentActivity>

    @After fun close() { scenario.close() }

    /** No Compose test rule: its clock stands still while the test sleeps, and these need the real one. */
    private fun show(page: @Composable () -> Unit) {
        scenario = ActivityScenario.launch(ComponentActivity::class.java)
        scenario.onActivity {
            val style = if (theme == "dark") SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
            it.enableEdgeToEdge(style, style)
            it.setContent { NuphosTheme { Box(Modifier.fillMaxSize().background(NuphosTheme.colors.canvas).safeDrawingPadding()) { page() } } }
        }
    }

    private fun shot(name: String) {
        val image = inst.uiAutomation.takeScreenshot() ?: error("No screenshot")
        File(inst.targetContext.getExternalFilesDir(null), "tmp-$name-$theme.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun article() {
        show { ChangelogArticlePage("https://nuphos.ai/changelog/bot-templates", onBack = {}) }
        Thread.sleep(6_000)
        shot("article")
        Thread.sleep(9_000) // Past the page's 12 s limit: a page that has loaded must stay.
        shot("article-15s")
    }

    private fun list(name: String, feed: String) {
        val preferences = inst.targetContext.getSharedPreferences("whats-new-shots", Context.MODE_PRIVATE).also { it.edit().clear().commit() }
        val store = WhatsNew(preferences, download = { feed })
        show { WhatsNewPage(store, onBack = {}, onOpen = {}) }
        Thread.sleep(2_000)
        check(store.entries != null)
        shot(name)
    }

    @Test fun empty() = list("empty", """{"version":1,"entries":[]}""")

    @Test fun articles() = list("list", listOf("Share a Bot with your team", "Boards your whole team can edit", "Talk to a Bot")
        .joinToString(",", """{"version":1,"entries":[""", "]}") {
            val slug = it.lowercase().replace(' ', '-')
            """{"slug":"$slug","title":"$it","summary":"What changed, on which apps, and how to try it.","date":"2026-12-20","url":"https://nuphos.ai/changelog/$slug"}"""
        })

    @Test fun error() {
        val preferences = inst.targetContext.getSharedPreferences("whats-new-shots", Context.MODE_PRIVATE).also { it.edit().clear().commit() }
        val store = WhatsNew(preferences, download = { throw IOException("offline") })
        show { WhatsNewPage(store, onBack = {}, onOpen = {}) }
        Thread.sleep(2_000)
        check(store.failed)
        shot("error")
    }
}
