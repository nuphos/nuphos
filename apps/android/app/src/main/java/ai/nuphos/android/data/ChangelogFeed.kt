package ai.nuphos.android.data

import android.os.LocaleList
import java.io.IOException
import java.time.LocalDate
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

data class ChangelogEntry(val slug: String, val title: String, val summary: String, val date: LocalDate, val url: String)

/** The public changelog on nuphos.ai, in the website's languages; an entry not translated yet stays in English. */
object ChangelogFeed {
    private const val HOST = "nuphos.ai"
    private const val MAX_BYTES = 1L shl 20

    /** The website's languages other than English, which has no prefix. */
    private val sitePrefixes = setOf("zh-TW", "zh-CN", "ja", "ko", "th", "id", "es")

    /** No session, cookies or app headers: this is a public file on another host. */
    private val client by lazy { OkHttpClient.Builder().callTimeout(10, TimeUnit.SECONDS).build() }

    /** The feed in [prefix]'s language; without a prefix, in English. */
    fun feedUrl(prefix: String): String =
        HttpUrl.Builder().scheme("https").host(HOST).apply { if (prefix.isNotEmpty()) addPathSegment(prefix) }
            .addPathSegments("changelog/feed.json").build().toString()

    suspend fun download(prefix: String): String = withContext(Dispatchers.IO) {
        client.newCall(Request.Builder().url(feedUrl(prefix)).header("Accept", "application/json").build()).execute().use { response ->
            if (!response.isSuccessful) throw IOException("Changelog feed answered ${response.code}")
            val source = response.body.source()
            if (source.request(MAX_BYTES + 1)) throw IOException("Changelog feed is too large")
            source.readUtf8()
        }
    }

    /**
     * The same rules as Desktop's changelog-feed.ts, except that an entry needs no cover image: null for a feed this
     * app can't read; a broken entry is left out.
     */
    fun parse(text: String): List<ChangelogEntry>? {
        val feed = runCatching { Http.json.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return null
        if ((feed["version"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull != 1) return null
        return (feed["entries"] as? JsonArray ?: return null).mapNotNull { it as? JsonObject }.mapNotNull(::entry)
    }

    private fun entry(fields: JsonObject): ChangelogEntry? {
        fun string(name: String) = (fields[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val url = string("url")?.takeIf { articleUrl(it, null) != null } ?: return null
        return ChangelogEntry(
            slug = string("slug")?.takeIf { it.isNotBlank() } ?: return null,
            title = string("title")?.takeIf { it.isNotBlank() } ?: return null,
            summary = string("summary") ?: return null,
            date = string("date")?.let { runCatching { LocalDate.parse(it.take(10)) }.getOrNull() } ?: return null,
            url = url,
        )
    }

    /**
     * The page the app opens for a changelog address: without the site's header and footer, and in [prefix]'s language
     * when given. Not [embedded], the same page for the browser. Null for any other address.
     */
    fun articleUrl(address: String, prefix: String?, embedded: Boolean = true): String? {
        val url = address.toHttpUrlOrNull()?.takeIf(::isArticle) ?: return null
        val slug = url.pathSegments.drop(url.pathSegments.indexOf("changelog") + 1)
        val language = prefix ?: url.pathSegments.first().takeIf { it != "changelog" }.orEmpty()
        return url.newBuilder().encodedPath("/").apply {
            if (language.isNotEmpty()) addPathSegment(language)
            addPathSegment("changelog")
            slug.forEach(::addPathSegment)
            if (embedded) setQueryParameter("embed", "1") else removeAllQueryParameters("embed")
        }.build().toString()
    }

    private fun isArticle(url: HttpUrl): Boolean {
        if (!url.isHttps || url.host != HOST || url.port != 443 || url.username.isNotEmpty() || url.password.isNotEmpty()) return false
        val path = url.pathSegments.let { if (it.first() in sitePrefixes) it.drop(1) else it }
        return path.size >= 2 && path[0] == "changelog" && path[1].isNotEmpty()
    }

    fun sitePrefix(locales: LocaleList): String = sitePrefix(List(locales.size()) { locales[it] })

    /** The website prefix for the first of [locales] the app itself is translated into; French has no website version. */
    fun sitePrefix(locales: List<Locale>): String {
        for (locale in locales) when (locale.language) {
            "zh" -> return if (locale.script == "Hant" || locale.script.isEmpty() && locale.country in setOf("TW", "HK", "MO")) "zh-TW" else "zh-CN"
            "ja", "ko", "th", "es" -> return locale.language
            "id", "in" -> return "id"
            "en", "fr" -> return ""
        }
        return ""
    }
}
