package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.ui.chat.FailedSubmission
import ai.nuphos.android.ui.theme.NuphosTheme
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic UI only; no auth, transport or production activity. */
@RunWith(AndroidJUnit4::class)
class FailedSubmissionFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun aRejectedMessageStaysInTheChatWithItsReasonAndRetryAndEdit() {
        var retried = 0
        var edited = 0
        compose.setContent {
            NuphosTheme {
                Surface {
                    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).padding(16.dp)) {
                        FailedSubmission(
                            ChatRow.Failed("Restart the crashed pods", "The runtime could not take this message."),
                            true, { retried++ }, { edited++ },
                        )
                    }
                }
            }
        }
        compose.onNodeWithText("Restart the crashed pods").assertIsDisplayed()
        compose.onNodeWithText("Not sent").assertIsDisplayed()
        compose.onAllNodesWithText("The runtime could not take this message.").assertCountEquals(1)
        compose.onNodeWithTag("failed-submission-edit").assertIsDisplayed()
        compose.waitForIdle()
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.waitForIdleSync()
        File(inst.targetContext.getExternalFilesDir(null), "not-sent-with-reason-light.png").outputStream().use {
            inst.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        compose.onNodeWithTag("failed-submission-retry").performClick()
        compose.onNodeWithTag("failed-submission-edit").performClick()
        assertEquals(1, retried)
        assertEquals(1, edited)
    }
}
