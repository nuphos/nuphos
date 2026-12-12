package ai.nuphos.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.Words
import ai.nuphos.android.ui.chat.SummaryCard
import ai.nuphos.android.ui.chats.ChatRow
import ai.nuphos.android.ui.theme.NuphosTheme
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Synthetic rows only: a Bots row and a Bot details card keep iOS's measures (ConversationRow.swift,
 * AgentSummaryPanel.swift). Never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class BotsRowMetricsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun words() { Words.context = InstrumentationRegistry.getInstrumentation().targetContext }

    private fun chat(id: String, preview: String) = AgentConversation(sessionId = id, title = id, kind = "channel",
        lastActiveAt = Instant.now(), lastMessage = JsonValue.Obj(mapOf("text" to JsonValue.Str(preview))))

    @Test fun rowsKeepTheIosAvatarGutterAndOnePitch() {
        compose.setContent {
            NuphosTheme {
                Column {
                    ChatRow(chat("short", "Hi"), typing = false, selected = false, opening = false, pinned = false,
                        pinEnabled = false, onPin = {}, onOpen = {})
                    ChatRow(chat("long", "A newest post long enough to need both of the lines the row holds for it, and then some more."),
                        typing = false, selected = false, opening = false, pinned = false, pinEnabled = false, onPin = {}, onOpen = {})
                }
            }
        }
        val avatar = compose.onAllNodesWithTag("chat-avatar", useUnmergedTree = true)[0]
        avatar.assertWidthIsEqualTo(45.dp).assertHeightIsEqualTo(45.dp)
        // The avatar starts after iOS's 26dp state gutter.
        assertEquals(26f, avatar.getUnclippedBoundsInRoot().left.value, 0.5f)
        // A one-word post holds two lines too, so both rows share one pitch.
        val short = compose.onNodeWithTag("chat-row:short").getUnclippedBoundsInRoot()
        val long = compose.onNodeWithTag("chat-row:long").getUnclippedBoundsInRoot()
        assertEquals((long.bottom - long.top).value, (short.bottom - short.top).value, 0.5f)
    }

    @Test fun aBotWithNothingPostedKeepsTheSameRowPitch() {
        compose.setContent {
            NuphosTheme {
                Column {
                    ChatRow(AgentConversation(sessionId = "new", title = "new", kind = "channel", lastActiveAt = Instant.now()),
                        typing = false, selected = false, opening = false, pinned = false, pinEnabled = false, onPin = {}, onOpen = {})
                    ChatRow(chat("short", "Hi"), typing = false, selected = false, opening = false, pinned = false,
                        pinEnabled = false, onPin = {}, onOpen = {})
                }
            }
        }
        // Matches iOS `Text(channel.previewLine ?? "").lineLimit(2, reservesSpace: true)`: an empty-message row reserves 2 lines.
        val empty = compose.onNodeWithTag("chat-row:new").getUnclippedBoundsInRoot()
        val short = compose.onNodeWithTag("chat-row:short").getUnclippedBoundsInRoot()
        assertEquals((short.bottom - short.top).value, (empty.bottom - empty.top).value, 0.5f)
    }

    @Test fun summaryCardsPadSixteen() {
        compose.setContent { NuphosTheme { SummaryCard { Text("Runtime") } } }
        val card = compose.onNodeWithTag("summary-card").getUnclippedBoundsInRoot()
        val text = compose.onNodeWithText("Runtime").getUnclippedBoundsInRoot()
        assertEquals(card.left.value + 16f, text.left.value, 0.5f)
        assertEquals(card.top.value + 16f, text.top.value, 0.5f)
    }
}
