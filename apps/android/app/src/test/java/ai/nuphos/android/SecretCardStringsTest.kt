package ai.nuphos.android

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

/** What a secret's card says once its value is sent: sealed for a connector, word for word as on iOS, or saved on the runtime. */
class SecretCardStringsTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    /** Android's resource folder → iOS's language. */
    private val locales = mapOf("es" to "es", "fr" to "fr", "in" to "id", "ja" to "ja", "ko" to "ko", "th" to "th", "zh-rCN" to "zh-Hans", "zh-rTW" to "zh-Hant")

    private fun string(folder: String, key: String) =
        Regex("<string name=\"$key\">([^<]*)</string>").find(File(values.parentFile, "$folder/strings_composer.xml").readText())
            ?.groupValues?.get(1)?.replace("\\'", "'")

    @Test fun aSealedValuesTextMatchesIosInEveryLanguage() {
        val english = mapOf(
            "composer_secret_connector_saved" to "%1\$s sealed for the connector.",
            "composer_secret_connector_save_failed" to "Could not seal it for the connector: %1\$s",
        )
        for ((key, text) in english) assertEquals("values/$key", text, string("values", key))
        // `apps/android/app/src/main/res/values` → `apps`.
        val apps = generateSequence(values) { it.parentFile }.elementAt(6)
        val ios = Json.parseToJsonElement(File(apps, "ios/Shared/Localizable.xcstrings").readText()).jsonObject.getValue("strings").jsonObject
        for ((key, text) in english) {
            val translations = ios.getValue(text.replace("%1\$s", "%@")).jsonObject.getValue("localizations").jsonObject
            for ((folder, language) in locales) {
                val expected = translations.getValue(language).jsonObject.getValue("stringUnit").jsonObject.getValue("value").jsonPrimitive.content
                assertEquals("values-$folder/$key", expected.replace("%@", "%1\$s"), string("values-$folder", key))
            }
        }
    }

    @Test fun anOrdinarySecretsTextStillNamesTheRuntime() {
        assertEquals("%1\$s saved on the task's runtime.", string("values", "composer_secret_saved"))
        assertEquals("Could not save it on the agent's runtime: %1\$s", string("values", "composer_secret_save_failed"))
    }
}
