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
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.IOException
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Screenshots only: the live article page and the failed list, in the system theme. */
@RunWith(AndroidJUnit4::class)
class WhatsNewShotsTmpTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val theme = InstrumentationRegistry.getArguments().getString("theme") ?: "light"

    private fun show(page: @Composable () -> Unit) {
        compose.runOnIdle {
            val style = if (theme == "dark") SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
            compose.activity.enableEdgeToEdge(style, style)
            compose.setContent { NuphosTheme { Surface(Modifier.fillMaxSize()) { page() } } }
        }
    }

    private fun shot(name: String) {
        val image = inst.uiAutomation.takeScreenshot() ?: error("No screenshot")
        File(inst.targetContext.getExternalFilesDir(null), "tmp-$name-$theme.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun article() {
        show { ChangelogArticlePage("https://nuphos.ai/changelog/bot-templates", onBack = {}) }
        Thread.sleep(12_000)
        shot("article")
    }

    private fun list(name: String, feed: String) {
        val preferences = inst.targetContext.getSharedPreferences("whats-new-shots", Context.MODE_PRIVATE).also { it.edit().clear().commit() }
        val store = WhatsNew(preferences, download = { feed })
        show { WhatsNewPage(store, onBack = {}, onOpen = {}) }
        compose.waitUntil(5_000) { store.entries != null }
        Thread.sleep(500)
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
        compose.waitUntil(5_000) { store.failed }
        Thread.sleep(500)
        shot("error")
    }
}
