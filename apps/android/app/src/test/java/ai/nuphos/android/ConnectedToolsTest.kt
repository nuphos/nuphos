package ai.nuphos.android

import ai.nuphos.android.model.ConnectedTool
import ai.nuphos.android.model.ConnectedTools
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectedToolsTest {
    private val now = Instant.parse("2026-10-26T12:00:00Z")

    private fun tool(
        id: String, name: String? = "Claude Code", host: String? = null, local: Boolean = true,
        connectedAt: String? = "2026-10-20T10:00:00.000Z", lastUsedAt: String = "2026-10-26T09:00:00.000Z",
    ) = ConnectedTool(id, name, host, local, connectedAt, lastUsedAt)

    private fun rows(vararg tools: ConnectedTool, locale: Locale = Locale.US) =
        ConnectedTools.rows(tools.toList(), now, ZoneOffset.UTC, locale)

    @Test fun sortsTheMostRecentlyUsedFirst() {
        val rows = rows(tool("old", lastUsedAt = "2026-10-01T09:00:00.000Z"), tool("new"))
        assertEquals(listOf("new", "old"), rows.map { it.id })
        assertNotEquals(rows[0].lastUsed, rows[1].lastUsed)
    }

    @Test fun saysWhereAToolIsAndNamesOneThatGaveNoName() {
        val rows = rows(
            tool("a"),
            tool("b", name = "  ", host = "example.com", local = false, lastUsedAt = "2026-10-25T09:00:00.000Z"),
            tool("c", name = null, local = false, connectedAt = null, lastUsedAt = "2026-10-24T09:00:00.000Z"),
        )
        assertEquals(listOf("Runs on a computer", "example.com", null), rows.map { it.place })
        assertEquals(listOf("Claude Code", "Unnamed tool", "Unnamed tool"), rows.map { it.name })
        assertEquals("Connected Oct 20", ConnectedTools.connected(rows[0]))
        assertEquals("Connection date unknown", ConnectedTools.connected(rows[2]))
        assertEquals(listOf("Last used 3 hrs ago", "Last used 1 day ago", "Last used 2 days ago"), rows.map(ConnectedTools::lastUsed))
        assertEquals("Last used just now", ConnectedTools.lastUsed(rows(tool("a", lastUsedAt = "2026-10-26T11:59:30.000Z"))[0]))
        assertTrue(ConnectedTools.disconnectMessage(rows[0]).startsWith("Connected Oct 20, last used 3 hrs ago. "))
        assertTrue(ConnectedTools.disconnectMessage(rows[2]).startsWith("Last used 2 days ago. "))
        assertTrue(ConnectedTools.disconnectMessage(rows[2]).endsWith("\n\nTasks it already started keep running, and webhooks it created stay."))
    }

    @Test fun addsTheYearOnlyForAnotherYear() {
        val tools = arrayOf(tool("this"), tool("last", connectedAt = "2025-10-20T10:00:00.000Z", lastUsedAt = "2026-10-25T09:00:00.000Z"))
        assertEquals(listOf("Oct 20", "Oct 20, 2025"), rows(*tools).map { it.connected })
        for (tag in listOf("es", "fr", "id", "ja", "ko", "th", "zh-CN", "zh-TW")) {
            val (thisYear, lastYear) = rows(*tools, locale = Locale.forLanguageTag(tag)).map { it.connected!! }
            assertFalse("$tag: $thisYear", "2026" in thisYear)
            assertTrue("$tag: $thisYear", "20" in thisYear)
            assertTrue("$tag: $lastYear", "2025" in lastYear)
        }
    }

    @Test fun tellsApartToolsWithTheSameName() {
        // The same day: the time is added.
        val sameDay = rows(tool("a"), tool("b", connectedAt = "2026-10-20T11:30:00.000Z"))
        assertNotEquals(sameDay[0].connected, sameDay[1].connected)
        assertTrue(sameDay.all { ":" in it.connected!! && ":" !in it.lastUsed })

        // Still the same: the exact time each was last used.
        val same = rows(
            tool("a", connectedAt = null, lastUsedAt = "2026-10-26T09:50:00.000Z"),
            tool("b", connectedAt = null, lastUsedAt = "2026-10-26T09:10:00.000Z"),
        )
        assertNotEquals(same[0].lastUsed, same[1].lastUsed)
        assertTrue(same.all { ":" in it.lastUsed })

        // Another day, or another name, needs neither.
        val days = rows(tool("a"), tool("b", connectedAt = "2026-10-22T10:00:00.000Z"), tool("c", name = "Cursor"))
        assertTrue(days.all { ":" !in it.connected!! && ":" !in it.lastUsed })
    }

    @Test fun wordsShipInEveryLanguage() {
        val values = File(System.getProperty("nuphos.strings")!!)
        val base = strings(File(values, FILE))
        val locales = values.parentFile!!.listFiles { dir -> File(dir, FILE).isFile && dir != values }!!
        assertEquals(8, locales.size)
        val arguments = Regex("%\\d[$]s")
        for (dir in locales) {
            val translated = strings(File(dir, FILE))
            assertEquals(dir.name, base.keys, translated.keys)
            for ((key, text) in translated) {
                assertNotEquals("${dir.name} leaves $key in English", base[key], text)
                assertEquals("${dir.name} $key", arguments.findAll(base.getValue(key)).map { it.value }.toSet(), arguments.findAll(text).map { it.value }.toSet())
            }
        }
    }

    private fun strings(file: File) =
        Regex("""<string name="([^"]+)">(.*?)</string>""").findAll(file.readText()).associate { it.groupValues[1] to it.groupValues[2] }

    private companion object { const val FILE = "strings_connected_tools.xml" }
}
