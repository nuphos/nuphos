package ai.nuphos.android

import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.compose.material3.Text
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * A freshly booted emulator can apply a system overlay while tests run (#7131). That relaunches
 * the test activity, and the new one has none of the content the test set.
 */
class RuntimeOverlayChangeDeviceTest {
    @get:Rule val compose = createComposeRule()

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val overlay = "com.android.internal.display.cutout.emulation.tall"

    @After
    fun disableOverlay() = shell("cmd overlay disable $overlay")

    @Test
    fun contentSurvivesASystemOverlayChange() {
        compose.setContent { Text("Still here") }
        compose.onNodeWithText("Still here").assertIsDisplayed()

        val before = cutout()
        shell("cmd overlay enable $overlay")
        val deadline = SystemClock.uptimeMillis() + 10_000
        while (cutout() == before && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
        assertTrue("The overlay was not applied", cutout() != before)
        // The activity hears about the change just after the process does.
        SystemClock.sleep(1_000)

        compose.onNodeWithText("Still here").assertIsDisplayed()
    }

    private fun cutout(): String {
        val resources = instrumentation.targetContext.applicationContext.resources
        val id = resources.getIdentifier("config_mainBuiltInDisplayCutout", "string", "android")
        return resources.getString(id)
    }

    private fun shell(command: String) {
        val output = instrumentation.uiAutomation.executeShellCommand(command)
        ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }
}
