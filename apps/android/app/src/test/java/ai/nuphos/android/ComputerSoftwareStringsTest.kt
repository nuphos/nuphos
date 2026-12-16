package ai.nuphos.android

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

/** A computer's software sheet reads word for word as iOS's, in every language (#7042). */
class ComputerSoftwareStringsTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    /** `apps/android/app/src/main/res/values` → `apps`. */
    private val apps = generateSequence(values) { it.parentFile }.elementAt(6)
    private val catalog = Json.parseToJsonElement(File(apps, "ios/Shared/Localizable.xcstrings").readText()).jsonObject["strings"]!!.jsonObject
    private val locales = mapOf("es" to "es", "fr" to "fr", "in" to "id", "ja" to "ja", "ko" to "ko", "th" to "th", "zh-rCN" to "zh-Hans", "zh-rTW" to "zh-Hant")

    /** Android key → iOS key. */
    private val keys = mapOf(
        "software_update" to "Update", "software_updating" to "Updating…", "software_entry" to "Software",
        "software_on_this_computer" to "Software on this computer", "software_runtime" to "Nuphos runtime",
        "software_installing" to "Installing %@…", "software_couldnt_update" to "Couldn't update",
        "software_updated_version" to "%@ · Updated", "software_up_to_date" to "Up to date", "software_retry" to "Retry",
        "software_restarting_nuphos" to "Updating, restarting…", "software_restarting_nuphos_body" to "Tasks on %@ wait until it reconnects.",
        "software_restarting_cli" to "Restarting %@…", "software_restarting_cli_body" to "%@ Tasks on %@ wait until it is back. Other Tasks are not interrupted.",
        "software_failed" to "Couldn't update %@", "software_failed_body" to "%@ is still %@. Other CLIs, Nuphos and Tasks on other CLIs were not affected. Try again.",
        "software_cli_updated" to "%@ updated", "software_cli_updated_body" to "Send a message to continue a %@ Task that stopped. New Tasks use %@.",
        "software_up_to_date_body" to "Nuphos and its CLIs are on the latest version.", "software_available" to "Updates available",
        "software_ask_manager" to "Ask whoever manages this computer to update it.",
        "software_restarts_only" to "Restarts only %@.", "software_restarts_only_others" to "Restarts only %@. %@ and their Tasks keep running.",
        "software_footnote" to "Updating one CLI restarts only that CLI: only its running Tasks stop. Nuphos runtime restarts Nuphos and stops every running Task on %@.",
        "software_confirm_runtime_title" to "Update Nuphos runtime?", "software_confirm_title" to "Update %@?",
        "software_confirm_runtime" to "Restarts Nuphos on %@ now to install %@. Every Task running on it stops where it is. Send a message to continue a stopped Task. CLIs are not changed.",
        "software_confirm_cli" to "Restarts %@ on %@ now to install %@. A %@ Task running now stops where it is; other Tasks keep running. Send a message to continue a stopped Task.",
        "software_update_and_restart" to "Update and restart",
    )

    private fun stringsIn(dir: File): Map<String, String> = dir.listFiles { f -> f.name.startsWith("strings") && f.extension == "xml" }!!
        .flatMap { Regex("""<string name="([^"]+)">(.*?)</string>""").findAll(it.readText()).map { m -> m.groupValues[1] to unescape(m.groupValues[2]) } }
        .toMap()

    private fun unescape(text: String) = text.replace("\\'", "'").replace("\\\"", "\"").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")

    /** iOS's `%@` and `%2$@` as Android's positional `%1$s`, `%2$s`. */
    private fun android(text: String): String {
        var n = 0
        return Regex("""%(?:(\d+)\$)?@""").replace(text) { m -> "%" + (m.groupValues[1].ifEmpty { (++n).toString() }) + "\$s" }
    }

    private fun ios(key: String, lang: String?): String? {
        val entry = catalog[key]?.jsonObject ?: return null
        val unit = (entry["localizations"] as? JsonObject)?.get(lang ?: "en")?.jsonObject?.get("stringUnit")?.jsonObject
        return unit?.get("value")?.jsonPrimitive?.content ?: key.takeIf { lang == null }
    }

    @Test fun englishMatchesIos() {
        val strings = stringsIn(values)
        for ((key, source) in keys) assertEquals("values/$key", android(ios(source, null)!!), strings[key])
    }

    @Test fun everyLanguageMatchesIosTranslation() {
        for ((folder, lang) in locales) {
            val strings = stringsIn(File(values.parentFile, "values-$folder"))
            for ((key, source) in keys) {
                val expected = ios(source, lang)
                assertNotNull("iOS has no $lang for \"$source\"", expected)
                assertEquals("values-$folder/$key", android(expected!!), strings[key])
            }
        }
    }

    @Test fun everyLanguageKeepsEachArgument() {
        for (folder in listOf("") + locales.keys.map { "-$it" }) {
            val strings = stringsIn(File(values.parentFile, "values$folder"))
            for ((key, source) in keys) {
                val count = Regex("""%(?:\d+\$)?@""").findAll(source).count()
                for (i in 1..count) assertEquals("values$folder/$key keeps %$i\$s", true, strings[key].orEmpty().contains("%$i\$s"))
            }
        }
    }
}
