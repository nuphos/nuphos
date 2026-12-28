package ai.nuphos.android

import ai.nuphos.android.data.ChangelogFeed
import ai.nuphos.android.session.WhatsNew
import java.io.File
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WhatsNewTest {
    private fun entry(slug: String, extra: String = "") =
        """{"slug":"$slug","title":"Title","summary":"","date":"2026-12-18","coverUrl":null,"url":"https://nuphos.ai/changelog/$slug"$extra}"""

    private fun feed(vararg entries: String, version: String = "1") = """{"version":$version,"entries":[${entries.joinToString(",")}]}"""

    @Test fun readsVersionOneInPublishedOrder() {
        val entries = ChangelogFeed.parse(feed(entry("b", ""","unknown":{"x":1}"""), entry("a")))!!
        assertEquals(listOf("b", "a"), entries.map { it.slug })
        assertEquals("2026-12-18", entries[0].date.toString())
        assertEquals(emptyList<Any>(), ChangelogFeed.parse(feed()))
    }

    @Test fun refusesAFeedItCannotRead() {
        for (text in listOf("", "<html>", "[]", "{}", """{"version":1}""", feed(entry("a"), version = "2"), feed(entry("a"), version = "\"1\"")))
            assertNull(text, ChangelogFeed.parse(text))
    }

    @Test fun leavesOutBrokenEntriesOnly() {
        val broken = listOf(
            "3", entry(""), entry("x").replace("\"Title\"", "null"), entry("x").replace("\"summary\":\"\"", "\"summary\":1"),
            entry("x").replace("2026-12-18", "soon"), entry("x").replace("https://nuphos.ai/changelog/x", "https://example.com/changelog/x"),
        )
        assertEquals(listOf("good"), ChangelogFeed.parse(feed(*broken.toTypedArray(), entry("good")))!!.map { it.slug })
    }

    @Test fun opensOnlyChangelogArticlesInTheApp() {
        assertEquals("https://nuphos.ai/changelog/a?embed=1", ChangelogFeed.articleUrl("https://nuphos.ai/changelog/a", ""))
        assertEquals("https://nuphos.ai/zh-TW/changelog/a?embed=1", ChangelogFeed.articleUrl("https://nuphos.ai/changelog/a", "zh-TW"))
        assertEquals("https://nuphos.ai/ja/changelog/a?embed=1#part", ChangelogFeed.articleUrl("https://nuphos.ai/ja/changelog/a?embed=1#part", null))
        for (address in listOf(
            "http://nuphos.ai/changelog/a", "https://nuphos.ai.example.com/changelog/a", "https://user@nuphos.ai/changelog/a",
            "https://nuphos.ai:8443/changelog/a", "https://nuphos.ai/changelog/", "https://nuphos.ai/pricing", "https://nuphos.ai/changelog/../pricing",
            "https://nuphos.ai/fr/changelog/a", "https://nuphos.ai/changelogs/a", "javascript:alert(1)", "intent://nuphos.ai/changelog/a",
        )) assertNull(address, ChangelogFeed.articleUrl(address, null))
    }

    @Test fun picksTheWebsiteLanguageTheAppShows() {
        fun prefix(vararg tags: String) = ChangelogFeed.sitePrefix(tags.map(Locale::forLanguageTag))
        assertEquals("zh-TW", prefix("zh-TW"))
        assertEquals("zh-TW", prefix("zh-Hant-HK"))
        assertEquals("zh-CN", prefix("zh-Hans-TW"))
        assertEquals("zh-CN", prefix("zh-SG"))
        assertEquals("id", prefix("id-ID"))
        assertEquals("ja", prefix("ja-JP"))
        assertEquals("", prefix("en-GB"))
        assertEquals("", prefix("fr-FR", "ja-JP"))
        assertEquals("ko", prefix("de-DE", "ko-KR"))
        assertEquals("", prefix("de-DE"))
    }

    @Test fun marksArticlesPublishedAfterTheLastOneSeen() {
        val entries = ChangelogFeed.parse(feed(entry("c"), entry("b"), entry("a")))!!
        assertEquals(0, WhatsNew.newCount(entries, "c"))
        assertEquals(2, WhatsNew.newCount(entries, "a"))
        assertEquals(1, WhatsNew.newCount(entries, "gone"))
        assertEquals(1, WhatsNew.newCount(entries, null))
        assertEquals(0, WhatsNew.newCount(emptyList(), null))
    }

    @Test fun everyStringIsTranslatedInEveryLocale() {
        val values = File(System.getProperty("nuphos.strings")!!)
        fun strings(dir: File) = Regex("""<string name="((?:whats_new|article|home_toolbar_account_new)[^"]*)">(.*?)</string>""")
            .findAll(File(dir, "strings.xml").readText()).associate { it.groupValues[1] to it.groupValues[2] }
        val base = strings(values)
        assertTrue(base.size >= 12)
        val locales = values.parentFile!!.listFiles { dir -> dir.name.startsWith("values-") && File(dir, "strings.xml").isFile }!!
        assertEquals(8, locales.size)
        for (dir in locales) {
            val translated = strings(dir)
            assertEquals(dir.name, base.keys, translated.keys)
            for ((key, text) in translated) assertTrue("${dir.name} leaves $key in English", text.isNotBlank() && text != base[key])
        }
    }
}
