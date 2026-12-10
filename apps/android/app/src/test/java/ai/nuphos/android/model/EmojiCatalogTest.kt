package ai.nuphos.android.model

import java.io.File
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** #5471: the picker offers Desktop's emoji set, named in the app's language. */
class EmojiCatalogTest {
    private val sample = """{"groups":["Smileys & emotion","Objects"],"emoji":[
        ["😀",0,"Grinning face","face grin"],["🫩",0,"Face with bags under eyes","tired"],["🔥",1,"Fire","flame hot"]]}"""

    @Test fun eachAppLanguageReadsItsOwnNames() {
        assertEquals("emoji/en.json", EmojiCatalog.asset(Locale.ENGLISH))
        assertEquals("emoji/zh-TW.json", EmojiCatalog.asset(Locale.forLanguageTag("zh-TW")))
        assertEquals("emoji/zh-TW.json", EmojiCatalog.asset(Locale.forLanguageTag("zh-Hant")))
        assertEquals("emoji/zh-CN.json", EmojiCatalog.asset(Locale.forLanguageTag("zh-CN")))
        assertEquals("emoji/ja.json", EmojiCatalog.asset(Locale.JAPANESE))
        // Emojibase has no Indonesian names.
        assertEquals("emoji/en.json", EmojiCatalog.asset(Locale.forLanguageTag("in-ID")))
        listOf("en", "es", "fr", "ja", "ko", "th", "zh-CN", "zh-TW").forEach {
            assertTrue(it, File("src/main/assets/emoji/$it.json").isFile)
        }
    }

    @Test fun anEmojiTheDeviceCannotDrawIsLeftOut() {
        val catalog = EmojiCatalog.parse(sample) { it != "🫩" }
        assertEquals(listOf("Smileys & emotion", "Objects"), catalog.groups.map { it.name })
        assertEquals(listOf("😀"), catalog.groups[0].emoji.map { it.emoji })
        val none = EmojiCatalog.parse(sample) { it == "🔥" }
        assertEquals(listOf("Objects"), none.groups.map { it.name })
    }

    @Test fun aSearchMatchesNamesAndKeywords() {
        val catalog = EmojiCatalog.parse(sample)
        assertEquals(listOf("🔥"), catalog.search("HOT").flatMap { g -> g.emoji.map { it.emoji } })
        assertEquals(listOf("😀"), catalog.search(" grinning ").flatMap { g -> g.emoji.map { it.emoji } })
        assertEquals(catalog.groups, catalog.search(""))
        assertTrue(catalog.search("nothing like this").isEmpty())
    }

    @Test fun theShippedCatalogIsDesktopsSet() {
        val catalog = EmojiCatalog.parse(File("src/main/assets/emoji/en.json").readText())
        val all = catalog.groups.flatMap { it.emoji }
        assertEquals(1914, all.size)
        assertTrue(all.any { it.emoji == "👍" && it.label == "Thumbs up" })
        // No skin tone swatches, and nothing past Emoji 17 that the backend would refuse.
        assertFalse(catalog.groups.any { it.name.equals("Component", ignoreCase = true) })
        assertTrue(all.none { it.emoji == "🏻" })
        assertEquals(all.size, all.map { it.emoji }.toSet().size)
    }
}
