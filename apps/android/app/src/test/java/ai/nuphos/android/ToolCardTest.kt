package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ChannelItem
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.ToolCard
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** render_artifact and render_chart are cards, never folded into Worked or a run of tools (#5272). */
class ToolCardTest {
    private val artifact = ChatPart.Tool("art", "render_artifact", false, ChatPart.Tool.State.OutputAvailable,
        input = JsonValue.parse("""{"title":"Lisbon itinerary","kind":"html","content":"<h1>Lisbon</h1>"}"""))
    private val chartJson = JsonValue.parse("""{"type":"bar","title":"Trip budget","xKey":"item","series":[{"key":"eur"}],"data":[{"item":"Hotel","eur":240}]}""")
    private val chart = ChatPart.Tool("chart", "render_chart", false, ChatPart.Tool.State.OutputAvailable, input = chartJson, output = chartJson)
    private fun terminal(id: String) = ChatPart.Tool(id, "terminal", false, ChatPart.Tool.State.OutputAvailable)

    @Test fun parsesBothTools() {
        assertEquals(ToolCard.Artifact("art", "Lisbon itinerary", "html", "<h1>Lisbon</h1>"), ToolCard.from(artifact))
        val card = ToolCard.from(chart) as ToolCard.Chart
        assertEquals(listOf("eur" to "eur"), card.series)
        assertNull(ToolCard.from(chart.copy(state = ChatPart.Tool.State.OutputError)))
        assertNull(ToolCard.from(terminal("t")))
    }

    @Test fun aChartScaleHoldsZeroAndLosses() {
        fun bounds(json: String) = (ToolCard.from(chart.copy(input = JsonValue.parse(json), output = null)) as ToolCard.Chart).bounds
        assertEquals(0.0..240.0, bounds("""{"type":"bar","title":"t","xKey":"m","series":[{"key":"v"}],"data":[{"m":"a","v":240},{"m":"b","v":40}]}"""))
        assertEquals(-80.0..120.0, bounds("""{"type":"bar","title":"t","xKey":"m","series":[{"key":"v"}],"data":[{"m":"a","v":120},{"m":"b","v":-80}]}"""))
        assertEquals(-50.0..0.0, bounds("""{"type":"line","title":"t","xKey":"m","series":[{"key":"v"}],"data":[{"m":"a","v":-50},{"m":"b","v":-10}]}"""))
        assertEquals(0.0..1.0, bounds("""{"type":"bar","title":"t","xKey":"m","series":[{"key":"v"}],"data":[{"m":"a","v":0}]}"""))
    }

    @Test fun cardsStayOutOfWorkedAndToolRuns() {
        val message = ChatMessage(id = "m", parts = listOf(
            ChatPart.Text(text = "Let me look."), terminal("a"), artifact, chart, terminal("b"), ChatPart.Text(text = "Opened them beside the chat."),
        ))
        val rows = ChatRow.rows(listOf(message))
        val top = rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId }
        assertEquals(listOf("art", "chart"), top)
        val nested = rows.flatMap { row -> (row as? ChatRow.Work)?.rows.orEmpty() + (row as? ChatRow.ToolRun)?.rows.orEmpty() }
        assertTrue(nested.none { it is ChatRow.Tool && ToolCard.from(it.part) != null })
    }

    @Test fun aBotsCardsSitInTheChatByTime() {
        val card = ToolCard.from(artifact)!!
        val items = ChannelPost.items(emptyList(), emptyList(), emptyList(), cards = listOf(Instant.parse("2026-11-08T09:55:30Z") to card))
        assertEquals(listOf(ChannelItem.Card(card)), items)
    }

    private val changes = """{"updated":["title"],"changes":{"name":{"from":"Helper","to":"Release Helper"},"instructions":{"from":"a","to":"b"}}}"""
    private fun quoted(json: String) = "\"" + json.replace("\"", "\\\"") + "\""
    private fun update(output: String?, name: String = "update_self", state: ChatPart.Tool.State = ChatPart.Tool.State.OutputAvailable) =
        ChatPart.Tool("u", name, false, state, output = output?.let { JsonValue.parse(it) })

    @Test fun aBotsSettingsChangeIsACard() {
        val expected = ToolCard.SettingsChange("u", listOf(
            ToolCard.SettingsChange.Change("name", "Helper", "Release Helper"), ToolCard.SettingsChange.Change("instructions", "a", "b")))
        assertEquals(expected, ToolCard.from(update(changes)))
        // JSON text and MCP text content carry the same result.
        assertEquals(expected, ToolCard.from(update(quoted(changes))))
        assertEquals(expected, ToolCard.from(update("""[{"type":"text","text":${quoted(changes)}}]""")))
        assertEquals(expected, ToolCard.from(update(changes, name = "mcp__nuphos-tools__update_self")))
    }

    @Test fun aSettingsCallThatChangedNothingStaysAToolRow() {
        assertNull(ToolCard.from(update("""{"updated":[],"changes":{}}""")))
        assertNull(ToolCard.from(update(null)))
        assertNull(ToolCard.from(update(changes, state = ChatPart.Tool.State.OutputError)))
        assertNull(ToolCard.from(update(changes, name = "my_update_self_x")))
    }
}
