package ai.nuphos.android

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Account page strings added for iOS parity must ship in every language the app is translated into. */
class AccountStringsParityTest {
    private val values = File(System.getProperty("nuphos.strings")!!)
    private val keys = listOf("profile_close_account")

    private fun stringsIn(file: File): Map<String, String> =
        Regex("""<string name="([^"]+)">(.*?)</string>""").findAll(file.readText()).associate { it.groupValues[1] to it.groupValues[2] }

    @Test fun closeAccountLabelIsTranslatedInEveryLocale() {
        val base = stringsIn(File(values, "strings.xml"))
        val locales = values.parentFile!!.listFiles { dir -> dir.name.startsWith("values-") }!!
            .map { File(it, "strings.xml") }.filter { it.isFile }
        assertEquals(8, locales.size)
        for (file in locales) {
            val strings = stringsIn(file)
            assertTrue("values/strings.xml is missing ${keys.first()}", base.keys.containsAll(keys))
            for (key in keys) {
                val text = strings[key]
                assertTrue("${file.parentFile.name} is missing $key", !text.isNullOrBlank())
                assertTrue("${file.parentFile.name} leaves $key in English", text != base[key])
            }
        }
    }
}
