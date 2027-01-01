package ai.nuphos.android

import ai.nuphos.android.data.ChangelogFeed
import ai.nuphos.android.session.WhatsNew
import android.content.SharedPreferences
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.Locale
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    @Test fun opensTheBrowserWithTheSitesHeader() {
        fun browser(address: String, prefix: String?) = ChangelogFeed.articleUrl(address, prefix, embedded = false)
        assertEquals("https://nuphos.ai/changelog/a", browser("https://nuphos.ai/changelog/a", ""))
        assertEquals("https://nuphos.ai/ja/changelog/a", browser("https://nuphos.ai/changelog/a?embed=1", "ja"))
        assertEquals("https://nuphos.ai/ja/changelog/a?from=app#part", browser("https://nuphos.ai/changelog/a?embed=1&from=app#part", "ja"))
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

    @Test fun readsTheFeedInTheWebsiteLanguage() {
        assertEquals("https://nuphos.ai/changelog/feed.json", ChangelogFeed.feedUrl(""))
        assertEquals("https://nuphos.ai/zh-TW/changelog/feed.json", ChangelogFeed.feedUrl("zh-TW"))
    }

    private val saved = mutableMapOf<String, Any?>()
    private var prefix = ""
    private val asked = mutableListOf<String>()
    private var broken = mapOf<String, String?>()

    /** Answers with a title naming the language; [broken] languages answer their text, or fail when it is null. */
    private fun store() = WhatsNew(preferences(saved), { prefix }, download = {
        asked += it
        if (it in broken) broken[it] ?: throw IOException("offline")
        else feed(entry("b"), entry("a")).replace("Title", "Title in ${it.ifEmpty { "English" }}")
    })

    private fun WhatsNew.read(): String? { runBlocking { refresh() }; return entries?.first()?.title }

    @Test fun aNewLanguageReadsTheFeedAgainAndKeepsWhatWasSeen() {
        val store = store()
        assertEquals("Title in English", store.read())
        store.markSeen()
        prefix = "zh-TW"
        assertEquals("a recent copy in another language is not kept", "Title in zh-TW", store.read())
        assertFalse(store.unread)
        store.read()
        assertEquals("a recent copy in the same language is", listOf("", "zh-TW"), asked)

        val relaunched = store()
        assertEquals("Title in zh-TW", relaunched.entries!!.first().title)
        assertEquals("zh-TW", relaunched.entriesPrefix)
        relaunched.read()
        assertEquals(2, asked.size)
        prefix = ""
        assertEquals("Title in English", relaunched.read())
        assertFalse(relaunched.unread)
    }

    @Test fun aCopySavedBeforeLanguagesWereKeptIsEnglish() {
        saved += mapOf("feed" to feed(entry("b")), "fetchedAt" to System.currentTimeMillis(), "seenSlug" to "b")
        val store = store()
        store.read()
        assertEquals(emptyList<String>(), asked)
        prefix = "ja"
        assertEquals("Title in ja", store.read())
        assertFalse(store.unread)
    }

    @Test fun aLanguageThatCannotBeReadShowsEnglishAndIsAskedForAgain() {
        prefix = "ja"
        for (answer in listOf(null, "<html>", feed(entry("a"), version = "2"))) {
            asked.clear()
            broken = mapOf("ja" to answer)
            val store = store()
            assertEquals("Title in English", store.read())
            assertFalse(store.failed)
            assertEquals("", store.entriesPrefix)
            broken = emptyMap()
            assertEquals("Title in ja", store.read())
            assertEquals(listOf("ja", "", "ja"), asked)
            saved.clear()
        }
    }

    @Test fun keepsTheSavedCopyWhenEnglishFailsToo() {
        val store = store()
        store.read()
        prefix = "ja"
        broken = mapOf("ja" to null, "" to null)
        assertEquals("Title in English", store.read())
        assertTrue(store.failed)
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

    /** Preferences over [values], with the calls [WhatsNew] makes. */
    private fun preferences(values: MutableMap<String, Any?>): SharedPreferences {
        lateinit var editor: SharedPreferences.Editor
        editor = fake { name, args ->
            if (name.startsWith("put")) values[args[0] as String] = args[1] else check(name == "apply") { name }
            editor.takeIf { name != "apply" }
        }
        return fake { name, args ->
            when (name) {
                "getString", "getLong" -> values[args[0]] ?: args[1]
                "edit" -> editor
                else -> error(name)
            }
        }
    }

    private inline fun <reified T> fake(crossinline call: (String, Array<Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, args ->
            call(method.name, args ?: emptyArray())
        } as T
}
