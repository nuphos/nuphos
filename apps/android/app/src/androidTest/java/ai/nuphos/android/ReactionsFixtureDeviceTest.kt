package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.Reactor
import ai.nuphos.android.ui.chat.ReactionChips
import ai.nuphos.android.ui.chat.ReactionPicker
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** #5471: reaction chips and the picker, with synthetic people only; no auth or transport. */
@RunWith(AndroidJUnit4::class)
class ReactionsFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val ann = Reactor("user", "u-ann", "Ann")
    private val bo = Reactor("user", "u-bo", "Bo")
    private val me = Reactor("user", "u-me", "Mia")
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"

    private fun chips(start: List<MessageReaction>, onSet: Boolean = true, picked: MutableList<String> = mutableListOf()) {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Surface {
                    var reactions by remember { mutableStateOf(start) }
                    var picking by remember { mutableStateOf(false) }
                    Column(Modifier.fillMaxSize().padding(12.dp)) {
                        ReactionChips(reactions, me,
                            onSet = if (onSet) { emoji, add -> reactions = MessageReaction.with(reactions, emoji, me, add) } else null,
                            onAdd = if (onSet) { { picking = true } } else null,
                            modifier = Modifier.fillMaxWidth().testTag("row"))
                        // Stands in for the long-press menu that opens the picker on a message with none yet.
                        if (onSet) TextButton(onClick = { picking = true }, Modifier.testTag("open-picker")) { Text("Add reaction") }
                    }
                    if (picking) ReactionPicker(onPick = { picked += it; reactions = MessageReaction.with(reactions, it, me, true); picking = false },
                        onDismiss = { picking = false })
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun aChipShowsTheCountAndWhoReacted() {
        chips(listOf(MessageReaction("👍", listOf(ann, me)), MessageReaction("🎉", listOf(bo))))
        compose.onNodeWithTag("reaction-chip:👍", useUnmergedTree = true).assertIsDisplayed()
            .assertContentDescriptionEquals("Ann and You reacted with 👍").assertIsSelected()
        compose.onNodeWithTag("reaction-chip:🎉", useUnmergedTree = true)
            .assertContentDescriptionEquals("Bo reacted with 🎉").assertIsNotSelected()
        compose.onNodeWithText("2", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun tappingAChipTakesBackOrAddsTheViewersReaction() {
        chips(listOf(MessageReaction("👍", listOf(ann, me)), MessageReaction("🎉", listOf(bo))))
        compose.onNodeWithTag("reaction-chip:👍", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("reaction-chip:👍", useUnmergedTree = true).assertContentDescriptionEquals("Ann reacted with 👍").assertIsNotSelected()
        compose.onNodeWithTag("reaction-chip:🎉", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("reaction-chip:🎉", useUnmergedTree = true).assertContentDescriptionEquals("Bo and You reacted with 🎉").assertIsSelected()
    }

    @Test fun aReadOnlyViewerSeesChipsButCannotChangeThem() {
        chips(listOf(MessageReaction("👍", listOf(ann))), onSet = false)
        compose.onNodeWithTag("reaction-chip:👍", useUnmergedTree = true).assertIsDisplayed().assertIsNotEnabled()
        compose.onNodeWithTag("reaction-add", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test fun manyChipsWrapInsideANarrowScreen() {
        val many = listOf("👍", "❤️", "😂", "🎉", "👀", "✅", "🚀", "🔥", "💯", "🙏").map { MessageReaction(it, listOf(ann, bo)) }
        chips(many)
        val row = compose.onNodeWithTag("row", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val add = compose.onNodeWithTag("reaction-add", useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val first = compose.onNodeWithTag("reaction-chip:👍", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("The add button wraps below the first line", add.top > first.bottom)
        many.forEach {
            val chip = compose.onNodeWithTag("reaction-chip:${it.emoji}", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
            assertTrue("${it.emoji} stays on screen", chip.right <= row.right + 0.5f && chip.left >= row.left - 0.5f)
        }
    }

    @Test fun thePickerSearchesByNameAndReactsWithThePick() {
        val picked = mutableListOf<String>()
        chips(emptyList(), picked = picked)
        compose.onNodeWithTag("reaction-add", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("open-picker").performClick()
        compose.onNodeWithTag("reaction-picker").assertIsDisplayed()
        compose.onNodeWithTag("reaction-recent").assertIsDisplayed()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("reaction-grid").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("reaction-search").performTextInput("rocket")
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("emoji:🚀", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("emoji:🚀", useUnmergedTree = true).assertContentDescriptionEquals("Rocket").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("reaction-picker").fetchSemanticsNodes().isEmpty() }
        assertEquals(listOf("🚀"), picked)
        compose.onNodeWithTag("reaction-chip:🚀", useUnmergedTree = true).assertContentDescriptionEquals("You reacted with 🚀").assertIsSelected()
    }

    @Test fun aSearchWithNoMatchSaysSo() {
        chips(emptyList())
        compose.onNodeWithTag("open-picker").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("reaction-grid").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("reaction-search").performTextInput("zzqqxx")
        compose.onNodeWithText("No emoji found").assertIsDisplayed()
    }
}
