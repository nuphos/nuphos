package ai.nuphos.android

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

/**
 * On a tablet (smallest width 600dp) the app calls the device a tablet, as iOS says "this iPad" on an iPad.
 * Every string that names the phone has a tablet form in that locale's `-sw600dp` resources.
 */
class TabletStringsTest {
    private val res = File(System.getProperty("nuphos.strings")!!).parentFile!!
    private val files = listOf("strings_phone_runtime.xml", "strings_vault.xml", "strings_onboarding.xml")

    // The words for "phone" and "tablet" in each locale.
    private val words = mapOf(
        "values" to (Regex("\\bphone\\b") to "tablet"),
        "values-zh-rTW" to (Regex("手機") to "平板"),
        "values-zh-rCN" to (Regex("手机") to "平板"),
        "values-ja" to (Regex("スマートフォン|電話") to "タブレット"),
        "values-ko" to (Regex("휴대전화|휴대폰") to "태블릿"),
        "values-es" to (Regex("teléfono") to "tableta"),
        "values-fr" to (Regex("téléphone") to "tablette"),
        "values-in" to (Regex("[Pp]onsel") to "tablet"),
        "values-th" to (Regex("โทรศัพท์") to "แท็บเล็ต"),
    )

    private fun strings(file: File): Map<String, String> {
        val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
        return (0 until nodes.length).map { nodes.item(it) as Element }.associate { it.getAttribute("name") to it.textContent }
    }

    private fun args(text: String) = Regex("%\\d+\\$[sd]").findAll(text).map { it.value }.toList()

    @Test fun everyStringThatNamesThePhoneSaysTabletOnATablet() {
        val locales = res.listFiles { dir -> files.any { File(dir, it).exists() } }!!.map { it.name }.toSet()
        assertEquals(words.keys, locales)
        for ((locale, word) in words) {
            val (phone, tablet) = word
            val tabletFile = File(res, "$locale-sw600dp/strings_tablet.xml")
            assertTrue("$locale-sw600dp/strings_tablet.xml", tabletFile.exists())
            val overrides = strings(tabletFile)
            val phoneStrings = files.flatMap { strings(File(res, "$locale/$it")).entries }.filter { phone.containsMatchIn(it.value) }
            assertTrue("$locale names the phone", phoneStrings.isNotEmpty())
            for ((key, text) in phoneStrings) {
                val onTablet = overrides[key]
                assertTrue("$key in $locale-sw600dp", onTablet != null)
                assertFalse("$key in $locale-sw600dp still names the phone: $onTablet", phone.containsMatchIn(onTablet!!))
                assertTrue("$key in $locale-sw600dp names the tablet: $onTablet", onTablet.contains(tablet, ignoreCase = true))
                assertEquals("$key arguments in $locale-sw600dp", args(text), args(onTablet))
            }
            // Only strings that name the phone change on a tablet.
            val base = files.flatMap { strings(File(res, "$locale/$it")).keys }.toSet()
            for (key in overrides.keys) assertTrue("$key in $locale-sw600dp has a phone form", key in base)
        }
    }
}
