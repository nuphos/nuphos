package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.IntegrationCard
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * An integration question in the chat itself offers the credential picker and Connectors, as on iOS.
 * Synthetic conversation only; no account, network or preference.
 */
@RunWith(AndroidJUnit4::class)
class IntegrationCardFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun anIntegrationQuestionOffersItsActionsInTheChat() {
        // The store is confined to the main thread: without consent it disposes itself there.
        val (agents, session) = compose.runOnUiThread {
            val store = AgentStore("synthetic-no-credentials", InstrumentationRegistry.getInstrumentation().targetContext)
            store to store.session("integration-card", "Preview push-a")
        }
        val ask = ChatPart.Tool(toolCallId = "ask", toolName = "request_user_decision", isDynamic = true, state = ChatPart.Tool.State.OutputAvailable,
            input = JsonValue.Obj(mapOf("category" to JsonValue.Str("integration"), "question" to JsonValue.Str("Connect Trello for this conversation?"),
                "providers" to JsonValue.Arr(listOf(JsonValue.Str("trello"))))))
        var connectors = 0
        compose.setContent {
            NuphosTheme {
                androidx.compose.runtime.CompositionLocalProvider(LocalAgentStore provides agents) {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.padding(start = 16.dp, end = 16.dp, top = 72.dp)) {
                        IntegrationCard(ask, session) { connectors++ }
                    }
                }
            }
        }
        compose.onNodeWithText("Connect Trello for this conversation?").assertIsDisplayed()
        compose.onNodeWithText("Open Connectors").assertIsDisplayed()
        capture("integration-card")
        compose.onNodeWithTag("integration-connectors").performClick()
        assertEquals(1, connectors)
        compose.onNodeWithTag("integration-choose").assertIsDisplayed()
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.getExternalFilesDir(null), "review-5956").apply { mkdirs() }
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
