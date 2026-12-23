package ai.nuphos.android

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.ui.chat.rememberLinkHandler
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A tapped link that no installed app handles (a `tel:` number on a device without a dialer) goes to
 * the platform UriHandler, which throws when nothing resolves it. The tap must not crash the app.
 */
@RunWith(AndroidJUnit4::class)
class LinkHandlerDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun aLinkNoAppHandlesDoesNotCrash() {
        lateinit var open: (String) -> Unit
        compose.setContent { open = rememberLinkHandler(rememberNavController()) }
        compose.waitForIdle()

        compose.runOnUiThread { open("x-nuphos-unhandled:+1-555-0100") }
    }
}
