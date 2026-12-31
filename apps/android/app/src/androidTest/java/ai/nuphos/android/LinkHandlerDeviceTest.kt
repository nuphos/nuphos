package ai.nuphos.android

import android.view.accessibility.AccessibilityEvent
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.ui.chat.rememberLinkHandler
import org.junit.Assert.assertEquals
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

    /** A design has no screen here, and the website would only hand it back, so it never reaches the browser. */
    @Test fun aPageForAComputerSaysSoAndLeavesOtherLinksToTheBrowser() {
        val opened = mutableListOf<String>()
        val browser = object : UriHandler { override fun openUri(uri: String) { opened += uri } }
        lateinit var open: (String) -> Unit
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides browser) { open = rememberLinkHandler(rememberNavController()) }
        }
        compose.waitForIdle()
        val site = "https://nuphos.ai/teams/507f1f77bcf86cd799439011"
        val message = compose.activity.getString(R.string.chat_link_open_on_computer)
        val said = runCatching {
            InstrumentationRegistry.getInstrumentation().uiAutomation.executeAndWaitForEvent(
                { compose.runOnUiThread { open("$site/designs/board-1?page=2") } },
                { it.eventType == AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED && it.text.any { text -> text.toString() == message } },
                5_000,
            )
        }.isSuccess
        assertEquals("The design went to the browser", emptyList<String>(), opened)
        assertEquals("Nothing said where the design opens", true, said)

        val outside = listOf("https://nuphos.ai/privacy", "https://nuphos.ai/terms", "$site/agent/chat-1?message=1", "https://example.com/docs")
        compose.runOnUiThread { outside.forEach(open) }
        assertEquals(outside, opened)
    }

    /** The website hands a Board straight back to the app, so a tapped one is opened here and never reaches the browser. */
    @Test fun aBoardOpensInTheAppAndNotInTheBrowser() {
        val opened = mutableListOf<String>()
        val browser = object : UriHandler { override fun openUri(uri: String) { opened += uri } }
        val links = (compose.activity.application as NuphosApplication).conversationLinks
        lateinit var open: (String) -> Unit
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides browser) { open = rememberLinkHandler(rememberNavController()) }
        }
        compose.waitForIdle()
        val board = "https://nuphos.ai/teams/507f1f77bcf86cd799439011/boards/board-1"
        try {
            for (link in listOf(board, "$board?view=1#item", board.removePrefix("https://nuphos.ai"))) {
                compose.runOnUiThread { links.clear(); open(link) }
                assertEquals("The Board went to the browser", emptyList<String>(), opened)
                assertEquals(board, links.value.value?.destination?.url)
            }
        } finally { compose.runOnUiThread { links.clear() } }
    }
}
