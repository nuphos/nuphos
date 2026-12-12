package ai.nuphos.android

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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

    /** A question waits in the Inbox: a read, waiting Bot says nothing over its face, but one that posted since still does, as does a Bot at work. */
    @Test fun aWaitingBotBubblesOnlyAnUnreadReply() {
        val question = listOf(InputRequest("question"))
        val asked = AgentConversation("asked", title = "Scribe", avatar = "02-leonardo", agentRuntime = "codex",
            inputRequests = question, unread = JsonValue.Bool(false),
            lastMessage = JsonValue.parse("""{"text":"Which region?","mine":false}"""))
        val posted = AgentConversation("posted", title = "Vermeer", avatar = "01-vermeer-girl", agentRuntime = "codex",
            inputRequests = question, unread = JsonValue.Bool(true),
            lastMessage = JsonValue.parse("""{"text":"Also, the deploy finished.","mine":false}"""))
        val working = AgentConversation("working", title = "Atlas", avatar = "07-ada", agentRuntime = "codex",
            runtimeState = JsonValue.parse("""{"state":"active","phase":"working"}"""), unread = JsonValue.Bool(true),
            lastMessage = JsonValue.parse("""{"text":"Found 3 launches.","mine":false}"""))
        val rows = listOf(asked, posted, working)
        compose.setContent {
            NuphosTheme { PinShelf(rows, status = { pinStatus(it, rows) }, enabled = true, onOpen = {}, onUnpin = {}, typing = { false }) }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("pin-bubble:posted").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val image = instrumentation.uiAutomation.takeScreenshot() ?: error("No synthetic screenshot")
        val uploaded = java.io.File(instrumentation.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        java.io.File(uploaded, "pin-waiting-unread-only.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
        compose.onNodeWithTag("pin-bubble:asked").assertDoesNotExist()
        compose.onNodeWithText("Which region?", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("Also, the deploy finished.", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("pinned-bot:asked").assertContentDescriptionEquals("Scribe, Needs your input")
        compose.onNodeWithTag("pinned-bot:posted").assertContentDescriptionEquals("Vermeer, Needs your input")
        compose.onNodeWithText("Found 3 launches.", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("pinned-bot:working").assertContentDescriptionEquals("Atlas, Running")
    }
}
