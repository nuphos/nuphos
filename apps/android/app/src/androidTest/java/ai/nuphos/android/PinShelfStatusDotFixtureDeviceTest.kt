package ai.nuphos.android

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.ui.chats.PinShelf
import ai.nuphos.android.ui.chats.pinStatus
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic Bots only: the pinned shelf marks a Bot that waits or is unread, but not one that is running. */
@RunWith(AndroidJUnit4::class)
class PinShelfStatusDotFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun aRunningBotWearsNoDotWhileWaitingAndUnreadBotsDo() {
        val running = AgentConversation("running", title = "Atlas", avatar = "07-ada", agentRuntime = "codex",
            runtimeState = JsonValue.parse("""{"state":"active","phase":"working"}"""))
        val waiting = AgentConversation("waiting", title = "Scribe", avatar = "02-leonardo", agentRuntime = "codex",
            inputRequests = listOf(InputRequest("question")))
        val unread = AgentConversation("unread", title = "Vermeer", avatar = "01-vermeer-girl", agentRuntime = "codex",
            unread = JsonValue.Bool(true))
        val rows = listOf(running, waiting, unread)
        compose.setContent {
            NuphosTheme { PinShelf(rows, status = { pinStatus(it, rows) }, enabled = true, onOpen = {}, onUnpin = {}) }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("pinned-bot:running").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("pin-status:running", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("pin-status:waiting", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("pin-status:unread", useUnmergedTree = true).assertExists()
        // The face still tells accessibility that the Bot is running.
        compose.onNodeWithTag("pinned-bot:running").assertContentDescriptionEquals("Atlas, Running")
    }
}
