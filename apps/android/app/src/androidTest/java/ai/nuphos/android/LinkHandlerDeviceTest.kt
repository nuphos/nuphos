package ai.nuphos.android

import android.view.accessibility.AccessibilityEvent
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.ui.chat.rememberLinkHandler
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A tapped link that no installed app handles (a `tel:` number on a device without a dialer) goes to
 * the platform UriHandler, which throws when nothing resolves it. The tap must not crash the app, and
 * it tells the person the link could not be opened.
 */
@RunWith(AndroidJUnit4::class)
class LinkHandlerDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun aLinkNoAppHandlesDoesNotCrash() {
        lateinit var open: (String) -> Unit
        compose.setContent { open = rememberLinkHandler(rememberNavController()) }
        compose.waitForIdle()
        // No assertion: an exception escaping the handler is uncaught on the UI thread and fails the run.
        compose.runOnUiThread { open("x-nuphos-unhandled:+1-555-0100") }
    }

    @Test fun aLinkNoAppHandlesSaysItCouldNotBeOpened() {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        lateinit var open: (String) -> Unit
        compose.setContent { open = rememberLinkHandler(rememberNavController()) }
        compose.waitForIdle()
        val message = compose.activity.getString(R.string.chat_link_unopenable)
        // Throws TimeoutException, failing the test, when no Toast with the message is announced.
        automation.executeAndWaitForEvent(
            { compose.runOnUiThread { open("x-nuphos-unhandled:+1-555-0100") } },
            { it.eventType == AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED && it.text.any { text -> text.toString() == message } },
            5_000,
        )
    }
}
