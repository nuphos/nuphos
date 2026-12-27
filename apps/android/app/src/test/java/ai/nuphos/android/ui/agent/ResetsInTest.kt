package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.WORD_JOINER
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.time.Instant

class ResetsInTest {
    private val now = Instant.parse("2026-09-15T12:20:00Z")
    private fun at(minutes: Double) = now.plusMillis((minutes * 60_000).toLong())

    @Test fun daysAndHoursThenHoursAndMinutesThenMinutes() {
        assertEquals(ResetsIn(2, 5, 59), ResetsIn.of(at(2 * 1440 + 5 * 60 + 59.0), now))
        assertEquals(ResetsIn(1, 0, 0), ResetsIn.of(at(1440.0), now))
        assertEquals(ResetsIn(0, 3, 20), ResetsIn.of(at(3 * 60 + 20.0), now))
        assertEquals(ResetsIn(0, 0, 12), ResetsIn.of(at(12.0), now))
        // Under a minute still reads as a minute away, never as "0m".
        assertEquals(ResetsIn(0, 0, 1), ResetsIn.of(at(0.25), now))
    }

    /** The days, hours and minutes strings' time in every language, from the first number through the last one's unit. */
    private val times = mapOf(
        "values" to listOf("2d 12h", "2h 12m", "2m"),
        "values-es" to listOf("2 d 12 h", "2 h 12 min", "2 min"),
        "values-fr" to listOf("2 j 12 h", "2 h 12 min", "2 min"),
        "values-in" to listOf("2 hari 12 j", "2 j 12 mnt", "2 mnt"),
        "values-ja" to listOf("2 日 12 時間", "2 時間 12 分", "2 分"),
        "values-ko" to listOf("2일 12시간", "2시간 12분", "2분"),
        "values-th" to listOf("2 วัน 12 ชม.", "2 ชม. 12 นาที", "2 นาที"),
        "values-zh-rCN" to listOf("2 天 12 小时", "2 小时 12 分钟", "2 分钟"),
        "values-zh-rTW" to listOf("2 天 12 小時", "2 小時 12 分鐘", "2 分鐘"),
    )

    @Test fun theTimeIsHeldTogetherInEveryLanguage() {
        val res = File(System.getProperty("nuphos.strings")!!).parentFile!!
        val translated = res.listFiles()!!.filter { File(it, "strings_agent.xml").exists() }.map { it.name }.toSet()
        assertEquals(translated, times.keys)
        for ((folder, expected) in times) {
            val xml = File(res, "$folder/strings_agent.xml").readText()
            for ((unit, time) in listOf("days", "hours", "minutes").zip(expected)) {
                val text = Regex("<string name=\"agent_resets_in_$unit\">([^<]*)</string>").find(xml)!!.groupValues[1].format(2, 12)
                val shown = unbrokenTime(text)
                assertEquals("$folder/$unit", text, shown.replace(WORD_JOINER, "").replace('\u00A0', ' '))
                assertEquals("$folder/$unit", text.replace(time, unbrokenTime(time)), shown)
                assertEquals("$folder/$unit", time.replace(Regex("\\p{M}"), "").length - 1, shown.count { it == WORD_JOINER.single() })
            }
        }
    }

    @Test fun aWordJoinerSitsBetweenTheTimesCharacters() {
        assertEquals("resets in 3\u2060h\u2060\u00A0\u20600\u2060m", unbrokenTime("resets in 3h 0m"))
        assertEquals("2\u2060\u00A0\u2060分\u2060鐘後重設", unbrokenTime("2 分鐘後重設"))
        // A vowel mark stays on its letter.
        assertEquals("2\u2060\u00A0\u2060น\u2060า\u2060ที", unbrokenTime("2 นาที"))
        assertEquals("resets soon", unbrokenTime("resets soon"))
    }

    @Test fun hiddenWhenUnknownOrPast() {
        assertNull(ResetsIn.of(null as String?, now))
        assertNull(ResetsIn.of("garbage", now))
        assertNull(ResetsIn.of(now, now))
        assertNull(ResetsIn.of("2026-09-15T11:00:00Z", now))
        assertEquals(ResetsIn(0, 0, 25), ResetsIn.of("2026-09-15T12:45:00Z", now))
    }
}
