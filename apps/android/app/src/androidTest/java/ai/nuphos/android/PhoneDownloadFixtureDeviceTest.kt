package ai.nuphos.android

import ai.nuphos.android.phone.PhoneAccount
import ai.nuphos.android.phone.PhoneRuntimeController
import ai.nuphos.android.phone.PhoneRuntimeHost
import ai.nuphos.android.phone.PhoneRuntimeProcess
import ai.nuphos.android.phone.PhoneRuntimeStore
import ai.nuphos.android.phone.RuntimeDelivery.Failure
import ai.nuphos.android.phone.RuntimeDelivery.Network
import ai.nuphos.android.phone.RuntimeDelivery.Session
import ai.nuphos.android.phone.RuntimeDelivery.Stage
import ai.nuphos.android.session.RuntimeGroup
import ai.nuphos.android.ui.agent.RuntimeInventoryHost
import ai.nuphos.android.ui.agent.ThisPhoneControls
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Real controller and controls, with simulated Play updates. No account, network or Play Store required. */
@RunWith(AndroidJUnit4::class)
class PhoneDownloadFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val play = FakeDelivery()
    private val store = object : PhoneRuntimeStore { override var enabledFor: String? = null }
    private val host = object : PhoneRuntimeHost {
        override var available = false
        override fun launch(account: PhoneAccount) = object : PhoneRuntimeProcess {
            override fun send(line: String) = true
            override suspend fun readLines(onLine: suspend (String) -> Unit): Unit = awaitCancellation()
            override fun stop(graceMillis: Long) = Unit
        }
    }

    private fun render(dark: Boolean, scale: Float) {
        compose.setContent {
            val scope = rememberCoroutineScope()
            val controller = remember {
                PhoneRuntimeController(
                    scope, Dispatchers.IO, host, store, label = "Test", delivery = play,
                ) { PhoneAccount("http://127.0.0.1", "test", "") }.also { it.foregroundChanged(true) }
            }
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                NuphosTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxWidth().testTag("fixture"), color = MaterialTheme.colorScheme.background) {
                        Surface(Modifier.padding(16.dp), shape = MaterialTheme.shapes.large) {
                            Column {
                                RuntimeInventoryHost(RuntimeGroup("this-phone", "Android Preview", null, emptyList()), phone = true, showCount = false)
                                ThisPhoneControls(controller)
                            }
                        }
                    }
                }
            }
        }
        compose.onNodeWithTag("this-phone-use").performClick()
    }

    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("capturePhoneDownload") != "true") return
        val bitmap = compose.onNodeWithTag("fixture").captureToImage().asAndroidBitmap()
        val dir = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
        File(dir, "download-$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    @Test fun lightDownloadAndStartup() = exerciseDownload(dark = false)

    @Test fun darkDownloadAndStartup() = exerciseDownload(dark = true)

    private fun exerciseDownload(dark: Boolean) {
        render(dark = dark, scale = 1f)
        val theme = if (dark) "dark" else "light"
        compose.runOnIdle {
            play.startResult(3)
            play.event(Session(3, Stage.Downloading, 86_000_000, 214_000_000))
        }
        compose.onNodeWithTag("this-phone-download").assertIsDisplayed()
        compose.onNodeWithTag("this-phone-download-cancel").assertIsDisplayed().assertHasClickAction()
        val progress = ProgressBarRangeInfo(86_000_000f / 214_000_000f, 0f..1f)
        compose.onNode(hasProgressBarRangeInfo(progress)).assertIsDisplayed()
        compose.onNodeWithTag("this-phone-download-retry").assertDoesNotExist()
        capture("$theme-progress")
        compose.runOnIdle { play.event(Session(3, Stage.Failed, failure = Failure.Network)) }
        compose.onNodeWithTag("this-phone-download-retry").assertIsDisplayed().assertHasClickAction()
        compose.onNodeWithTag("this-phone-download").assert(
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite),
        )
        capture("$theme-retry")
        compose.onNodeWithTag("this-phone-download-retry").performClick()
        // Disable auto-advance before composition so the test clock keeps the infinite animation alive.
        compose.mainClock.autoAdvance = false
        try {
            compose.runOnIdle {
                assertEquals(2, play.starts)
                play.startResult(5)
                play.event(Session(5, Stage.Downloading, 12_000_000, 0))
            }
            compose.mainClock.advanceTimeBy(400)
            compose.onNodeWithTag("this-phone-download").assertIsDisplayed()
            compose.onNodeWithTag("this-phone-download-retry").assertDoesNotExist()
            compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)).assertIsDisplayed()
            compose.onNodeWithTag("this-phone-download-cancel").assertIsDisplayed().assertHasClickAction()
            capture("$theme-unknown")
        } finally {
            compose.mainClock.autoAdvance = true
        }
        compose.runOnIdle { play.event(Session(5, Stage.Installing)) }
        val installing = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.phone_dl_install)
        compose.onNodeWithTag("this-phone-download").assertIsDisplayed().assertTextContains(installing, substring = true)
        compose.onNodeWithTag("this-phone-download-cancel").assertDoesNotExist()
        compose.onNodeWithTag("this-phone-download-retry").assertDoesNotExist()
        compose.onNodeWithTag("this-phone-stop").assertDoesNotExist()
        capture("$theme-installing")
        compose.runOnIdle {
            host.available = true
            play.event(Session(5, Stage.Installed))
        }
        compose.onNodeWithTag("this-phone-download").assertDoesNotExist()
        val starting = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.phone_runtime_starting)
        compose.onNodeWithTag("this-phone-status").assertTextContains(starting, substring = true)
        compose.onNodeWithTag("this-phone-stop").assertIsDisplayed().assertHasClickAction()
        capture("$theme-starting")
        compose.onNodeWithTag("this-phone-stop").performClick()
        compose.onNodeWithTag("this-phone-use").assertIsDisplayed()
    }

    @Test fun cancelActiveDownload() {
        render(dark = false, scale = 1f)
        compose.runOnIdle {
            play.startResult(5)
            play.event(Session(5, Stage.Downloading, 400, 0))
        }
        compose.onNodeWithTag("this-phone-download-cancel").performClick()
        compose.onNodeWithTag("this-phone-use").assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf(5), play.canceled) }
    }

    @Test fun meteredConnectionRequiresExplicitApproval() {
        play.connection = Network.Metered
        render(dark = false, scale = 1f)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        compose.onNodeWithTag("this-phone-download").assertTextContains(context.getString(R.string.phone_dl_metered), substring = true)
        compose.onNodeWithTag("this-phone-download-cancel").performClick()
        compose.onNodeWithTag("this-phone-use").performClick()
        compose.runOnIdle { assertEquals(0, play.starts) }
        compose.onNodeWithText(context.getString(R.string.agent_continue)).performClick()
        compose.runOnIdle { assertEquals(1, play.starts) }
    }

    @Test fun missingExecutableAfterInstallCanRecoverInPlace() {
        render(dark = false, scale = 1f)
        compose.runOnIdle {
            play.startResult(7)
            play.event(Session(7, Stage.Installed))
        }
        compose.onNodeWithTag("this-phone-download-cancel").assertIsDisplayed()
        compose.onNodeWithTag("this-phone-download-retry").assertIsDisplayed()
        compose.runOnIdle { host.available = true }
        compose.onNodeWithTag("this-phone-download-retry").performClick()
        compose.runOnIdle { assertEquals(1, play.starts) }
        compose.onNodeWithTag("this-phone-download").assertDoesNotExist()
        compose.onNodeWithTag("this-phone-stop").assertIsDisplayed().performClick()
    }

    @Test fun unsupportedPhoneHasNoRetryOrStartAction() {
        play.supported = false
        render(dark = false, scale = 1f)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        compose.onNodeWithTag("this-phone-download").assertTextContains(context.getString(R.string.phone_dl_unsupported), substring = true)
        compose.onNodeWithTag("this-phone-download-retry").assertDoesNotExist()
        compose.onNodeWithTag("this-phone-use").assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, play.starts) }
        capture("light-unsupported")
        compose.onNodeWithTag("this-phone-download-cancel").assertIsDisplayed().performClick()
        compose.runOnIdle { assertNull(store.enabledFor) }
        compose.onNodeWithTag("this-phone-download").assertDoesNotExist()
        compose.onNodeWithTag("this-phone-use").assertIsDisplayed()
    }

    @Test fun darkThemeAndLargeFontKeepRecoveryActionsVisible() {
        render(dark = true, scale = 2f)
        compose.runOnIdle { play.startError(Failure.Storage) }
        compose.onNodeWithTag("this-phone-download-retry").assertIsDisplayed().assertHasClickAction()
        compose.onNodeWithTag("this-phone-download-cancel").assertIsDisplayed().assertHasClickAction()
        capture("dark-large")
        compose.onNodeWithTag("this-phone-download-cancel").performClick()
        compose.onNodeWithTag("this-phone-use").assertIsDisplayed()
    }
}
