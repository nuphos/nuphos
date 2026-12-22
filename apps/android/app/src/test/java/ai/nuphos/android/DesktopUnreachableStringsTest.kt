package ai.nuphos.android

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

/** What a desktop viewer says of a computer it cannot reach: word for word as on iOS, in every language. */
class DesktopUnreachableStringsTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    /** Android's resource folder → iOS's language. */
    private val locales = mapOf("es" to "es", "fr" to "fr", "in" to "id", "ja" to "ja", "ko" to "ko", "th" to "th", "zh-rCN" to "zh-Hans", "zh-rTW" to "zh-Hant")
    private val english = "This computer isn't responding. It may be offline. Turn it on or reconnect it, then try again."

    private fun string(folder: String) =
        Regex("<string name=\"shell_desktop_unreachable\">([^<]*)</string>").find(File(values.parentFile, "$folder/strings_shell.xml").readText())
            ?.groupValues?.get(1)?.replace("\\'", "'")

    @Test fun theOfflineMessageMatchesIosInEveryLanguage() {
        assertEquals("values", english, string("values"))
        // `apps/android/app/src/main/res/values` → `apps`.
        val apps = generateSequence(values) { it.parentFile }.elementAt(6)
        val ios = Json.parseToJsonElement(File(apps, "ios/Shared/Localizable.xcstrings").readText()).jsonObject.getValue("strings").jsonObject
        val translations = ios.getValue(english).jsonObject.getValue("localizations").jsonObject
        for ((folder, language) in locales) {
            val expected = translations.getValue(language).jsonObject.getValue("stringUnit").jsonObject.getValue("value").jsonPrimitive.content
            assertEquals("values-$folder", expected, string("values-$folder"))
        }
    }
}
