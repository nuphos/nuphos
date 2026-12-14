package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.ui.chat.AgentCommand
import ai.nuphos.android.ui.chat.SlashCommands
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The composer's `/` menu, as Desktop's composerSlashCommands.test.ts pins it. */
class SlashCommandsTest {
    private val review = AgentCommand("review", "Review the current diff", "[effort]")
    private val visualize = AgentCommand("team:nuphos-visualize", "Show a chart inline")
    private val compact = AgentCommand("compact", "Summarize the conversation so far")
    private val commands = listOf(visualize, compact, review)

    @Test fun aSlashOpensTheMenuAtTheStartOrAfterASpaceOnly() {
        assertEquals("", SlashCommands.query("/"))
        assertEquals("rev", SlashCommands.query("/rev"))
        assertEquals("co", SlashCommands.query("Then run /co"))
        assertNull(SlashCommands.query("and/or"))
        assertNull(SlashCommands.query("/review "))
        assertNull(SlashCommands.query("https://example.com/a"))
        // A line break ends the word, so a pick cannot drop it.
        assertNull(SlashCommands.query("/co\n"))
        assertEquals("/co\n", SlashCommands.insert("/co\n", compact))
        assertEquals("re", SlashCommands.query("/co\n/re"))
        // Only with the caret at the end: the menu never rewrites text behind the caret.
        assertNull(SlashCommands.query(TextFieldValue("/rev now", TextRange(4))))
        assertEquals("rev", SlashCommands.query(TextFieldValue("/rev", TextRange(4))))
    }

    @Test fun matchesRankTheNameThenThePartPastItsScopeThenALaterWord() {
        assertEquals(listOf(compact, review, visualize), SlashCommands.matches(commands, ""))
        assertEquals(listOf(review), SlashCommands.matches(commands, "rev"))
        assertEquals(listOf(visualize), SlashCommands.matches(commands, "nu"))
        assertEquals(listOf(visualize), SlashCommands.matches(commands, "vis"))
        assertEquals(listOf(visualize), SlashCommands.matches(commands, "TEAM:"))
        assertEquals(emptyList<AgentCommand>(), SlashCommands.matches(commands, "-"))
        assertEquals(emptyList<AgentCommand>(), SlashCommands.matches(commands, "zz"))
    }

    @Test fun aPickWritesTheCommandInPlaceOfTheQuery() {
        assertEquals("/review ", SlashCommands.insert("/rev", review))
        assertEquals("Then run /compact ", SlashCommands.insert("Then run /co", compact))
        assertEquals("no token", SlashCommands.insert("no token", compact))
        assertEquals(0 until 7, SlashCommands.leading("/review the diff", commands))
        assertNull(SlashCommands.leading("/unknown", commands))
        assertNull(SlashCommands.leading("run /review", commands))
    }

    @Test fun theSnapshotListsTheCommandsAndARuntimeKeepsItsLastList() {
        fun command(name: String, description: String) = JsonValue.obj("name" to JsonValue.Str(name), "description" to JsonValue.Str(description))
        val snapshot = JsonValue.obj("commands" to JsonValue.Arr(listOf(command("/review", "Review"), command("bad name", "x"),
            command("review", "Again"), command("compact", "Summarize"))))
        assertEquals(listOf(AgentCommand("review", "Review"), AgentCommand("compact", "Summarize")), SlashCommands.listed(snapshot))
        assertNull(SlashCommands.listed(JsonValue.obj("state" to JsonValue.Str("idle"))))
        val runtime = "runtime-slash-test"
        assertEquals(2, SlashCommands.offered(snapshot, runtime).size)
        // A snapshot that lists none, such as a runtime not started yet, keeps the runtime's last list.
        assertEquals(2, SlashCommands.offered(JsonValue.obj(), runtime).size)
        assertEquals(emptyList<AgentCommand>(), SlashCommands.offered(JsonValue.obj(), null))
    }
}
