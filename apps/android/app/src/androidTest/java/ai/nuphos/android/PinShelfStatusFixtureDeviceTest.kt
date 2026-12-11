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

/** Synthetic Bots only: no pinned face wears a dot, yet accessibility hears whether a Bot runs, waits or is unread. */
@RunWith(AndroidJUnit4::class)
class PinShelfStatusFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun noPinnedBotWearsADotButEachSaysItsState() {
        val running = AgentConversation("running", title = "Atlas", avatar = "07-ada", agentRuntime = "codex",
            runtimeState = JsonValue.parse("""{"state":"active","phase":"working"}"""))
        val waiting = AgentConversation("waiting", title = "Scribe", avatar = "02-leonardo", agentRuntime = "codex",
            inputRequests = listOf(InputRequest("question")))
        val unread = AgentConversation("unread", title = "Vermeer", avatar = "01-vermeer-girl", agentRuntime = "codex",
            unread = JsonValue.Bool(true))
        val rows = listOf(running, waiting, unread)
        compose.setContent {
            NuphosTheme { PinShelf(rows, status = { pinStatus(it, rows) }, enabled = true, onOpen = {}, onUnpin = {}, typing = { false }) }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("pinned-bot:running").fetchSemanticsNodes().isNotEmpty() }
        for (row in rows) compose.onNodeWithTag("pin-status:${row.sessionId}", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("pinned-bot:running").assertContentDescriptionEquals("Atlas, Running")
        compose.onNodeWithTag("pinned-bot:waiting").assertContentDescriptionEquals("Scribe, Needs your input")
        compose.onNodeWithTag("pinned-bot:unread").assertContentDescriptionEquals("Vermeer, Unread posts")
    }
}
