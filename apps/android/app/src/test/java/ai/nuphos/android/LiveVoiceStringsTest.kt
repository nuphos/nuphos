package ai.nuphos.android

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The live voice call's copy in every locale, from iOS's Localizable.xcstrings. */
class LiveVoiceStringsTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    private val locales = values.parentFile!!.listFiles { dir -> dir.name == "values" || dir.name.startsWith("values-") }!!
        .filter { File(it, "strings_live_voice.xml").exists() }

    private fun strings(dir: File) = Regex("<string name=\"(live_voice_\\w+)\">([^<]*)</string>")
        .findAll(File(dir, "strings_live_voice.xml").readText()).associate { it.groupValues[1] to it.groupValues[2] }

    @Test fun everyLocaleHasEveryKeyWithTheSamePlaceholders() {
        assertEquals(9, locales.size)
        val english = strings(values)
        assertEquals(28, english.size)
        for (dir in locales) {
            val own = strings(dir)
            assertEquals("keys in ${dir.name}", english.keys, own.keys)
            for ((key, text) in own) {
                assertTrue("$key is blank in ${dir.name}", text.isNotBlank())
                val placeholders = { s: String -> Regex("%\\d\\$[sd]").findAll(s).map { it.value }.sorted().toList() }
                assertEquals("placeholders of $key in ${dir.name}", placeholders(english.getValue(key)), placeholders(text))
            }
        }
    }
}
