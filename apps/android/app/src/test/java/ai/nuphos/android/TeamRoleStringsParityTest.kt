package ai.nuphos.android

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

/**
 * The role names, summaries and can / can't rows read word for word as on Desktop, in every language (#6839).
 * Desktop's `memberRows.ts` gives the English for each role and row, its locale files the translations.
 */
class TeamRoleStringsParityTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    /** `apps/android/app/src/main/res/values` → `apps`. */
    private val apps = generateSequence(values) { it.parentFile }.elementAt(6)
    private val desktop = File(apps, "desktop/src")
    private val locales = mapOf("es" to "es", "fr" to "fr", "in" to "id", "ja" to "ja", "ko" to "ko", "th" to "th", "zh-rCN" to "zh-CN", "zh-rTW" to "zh-TW")

    private fun stringsIn(dir: File): Map<String, String> = dir.listFiles { f -> f.name.startsWith("strings") && f.extension == "xml" }!!
        .flatMap { Regex("""<string name="([^"]+)">(.*?)</string>""").findAll(it.readText()).map { m -> m.groupValues[1] to unescape(m.groupValues[2]) } }
        .toMap()

    private fun unescape(text: String) = text.replace("\\'", "'").replace("\\\"", "\"").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")

    /** The `case 'X': return t('…')` arms of one function in `memberRows.ts`. */
    private fun desktopCases(function: String): Map<String, String> {
        val source = File(desktop, "views/members/memberRows.ts").readText()
        val body = source.substringAfter("function $function(").substringBefore("\n}\n")
        return Regex("""case '([A-Za-z-]+)':\s*return t\(\s*'([^']*)'""").findAll(body).associate { it.groupValues[1] to it.groupValues[2] }
    }

    /** Android key → the English Desktop shows in that place. */
    private fun expectedEnglish(): Map<String, String> {
        val names = desktopCases("roleLabel").mapKeys { "team_role_" + it.key.lowercase() }
        val summaries = desktopCases("roleSummary").mapKeys { "team_role_summary_" + it.key.lowercase() }
        val rows = desktopCases("capabilityLabel").mapKeys { "team_capability_" + it.key.replace('-', '_') }
        assertEquals("roles on Desktop", 3, names.size)
        assertEquals("role summaries on Desktop", 3, summaries.size)
        assertEquals("capability rows on Desktop", 13, rows.size)
        return names + summaries + rows + mapOf("team_role_can" to "Can", "team_role_cannot" to "Can’t")
    }

    @Test fun englishMatchesDesktop() {
        val android = stringsIn(values)
        for ((key, english) in expectedEnglish()) assertEquals("values/$key", english, android[key])
    }

    @Test fun everyLanguageMatchesDesktopsTranslation() {
        val english = expectedEnglish()
        for ((folder, locale) in locales) {
            val translations = Json.parseToJsonElement(File(desktop, "i18n/locales/$locale.json").readText()).jsonObject
            val android = stringsIn(File(values.parentFile, "values-$folder"))
            for ((key, source) in english) {
                val expected = translations[source]?.jsonPrimitive?.content
                assertNotNull("Desktop $locale.json has no \"$source\"", expected)
                assertEquals("values-$folder/$key", expected, android[key])
            }
        }
    }

    @Test fun theRoleChangeConfirmationCarriesTheSummary() {
        val english = stringsIn(values)["team_role_change_confirm"]
        assertEquals("Change %1\$s to %2\$s? %3\$s", english)
        for (folder in locales.keys) {
            val text = stringsIn(File(values.parentFile, "values-$folder"))["team_role_change_confirm"]
            for (arg in listOf("%1\$s", "%2\$s", "%3\$s")) assertEquals("values-$folder keeps $arg once", 1, text.orEmpty().split(arg).size - 1)
        }
    }
}
