package ai.nuphos.android.model

import ai.nuphos.android.R
import java.io.File
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Chats list stamp: the time today, Yesterday, the weekday for a week, then a short date, as on iOS. */
class HistoryTimeStampTest {
    private val zone = ZoneId.of("UTC")
    // A Sunday, 09:41 local.
    private val now = Instant.parse("2026-11-15T09:41:00Z")
    private val locales = listOf("en", "es", "fr", "id", "ja", "ko", "th", "zh-CN", "zh-TW").map(Locale::forLanguageTag)

    private fun stamp(at: String, locale: Locale = Locale.US) = HistoryTime.stamp(Instant.parse(at), now, zone, locale)

    @Test fun todayIsTheClockTime() {
        assertEquals("12:05 AM", stamp("2026-11-15T00:05:00Z").replace(' ', ' '))
        assertEquals("9:41 AM", stamp("2026-11-15T09:41:00Z").replace(' ', ' '))
        // A stamp ahead of the clock still reads as today.
        assertEquals("11:00 AM", stamp("2026-11-15T11:00:00Z").replace(' ', ' '))
        assertEquals("09:41", stamp("2026-11-15T09:41:00Z", Locale.GERMANY))
    }

    @Test fun theDayBeforeIsYesterdayEvenJustAfterMidnight() {
        assertEquals(Words(R.string.convtext_yesterday), stamp("2026-11-14T23:59:00Z"))
        assertEquals("Yesterday", stamp("2026-11-14T00:00:00Z"))
    }

    @Test fun withinTheWeekIsTheWeekday() {
        assertEquals("Friday", stamp("2026-11-13T23:00:00Z"))
        assertEquals("Monday", stamp("2026-11-09T00:00:00Z"))
    }

    @Test fun aWeekBackIsAShortDateWithATwoDigitYear() {
        assertEquals("11/8/26", stamp("2026-11-08T12:00:00Z"))
        assertEquals("1/2/25", stamp("2025-01-02T12:00:00Z"))
        assertEquals("08/11/26", stamp("2026-11-08T12:00:00Z", Locale.UK))
    }

    @Test fun theDayBucketsFollowTheDeviceZone() {
        // 23:30 UTC on the 14th is already the 15th in Tokyo.
        val tokyo = ZoneId.of("Asia/Tokyo")
        assertEquals("8:30 AM", HistoryTime.stamp(Instant.parse("2026-11-14T23:30:00Z"), now, tokyo, Locale.US).replace(' ', ' '))
    }

    @Test fun everyShippedLocaleReadsInItsOwnLanguage() {
        for (locale in locales) {
            val weekday = stamp("2026-11-13T12:00:00Z", locale)
            assertEquals(locale.toLanguageTag(), DayOfWeek.FRIDAY.getDisplayName(TextStyle.FULL, locale), weekday)
            val date = stamp("2026-11-08T12:00:00Z", locale)
            assertTrue("$locale $date", date.any { it.isDigit() })
            assertTrue("$locale $date", Regex("(?<!\\d)26(?!\\d)").containsMatchIn(date))
            assertFalse("$locale $date", date.contains("2026"))
            assertTrue("$locale ${stamp("2026-11-15T09:41:00Z", locale)}", stamp("2026-11-15T09:41:00Z", locale).any { it.isDigit() })
        }
    }

    @Test fun yesterdayIsTranslatedInEveryShippedLanguage() {
        val res = File(checkNotNull(System.getProperty("nuphos.strings"))).parentFile
        val folders = res.listFiles { file -> file.name == "values" || file.name.startsWith("values-") && file.name.length <= 13 && File(file, "strings_conversation_text.xml").exists() }!!
        assertTrue(folders.size >= 9)
        for (folder in folders) {
            assertTrue(folder.name, File(folder, "strings_conversation_text.xml").readText().contains("name=\"convtext_yesterday\""))
        }
    }
}
