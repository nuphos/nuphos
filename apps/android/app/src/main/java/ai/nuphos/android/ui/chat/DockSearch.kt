package ai.nuphos.android.ui.chat

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private val explicitScheme = Regex("^https?://", RegexOption.IGNORE_CASE)
private val loopback = Regex("""^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)""", RegexOption.IGNORE_CASE)
private val ipv4 = Regex("""^(\d{1,3}(?:\.\d{1,3}){3})([:/?#]|$)""")
private val domain = Regex("""^[\w.-]+\.[a-z]{2,}([:/?#]|$)""", RegexOption.IGNORE_CASE)
private val whitespace = Regex("\\s+")
private val searchUrl = "https://www.google.com/search".toHttpUrl()

internal data class DockSearchAction(val url: HttpUrl, val isAddress: Boolean)

/** Keep the New Tab address rules in step with iOS. */
internal fun dockSearchAction(input: String): DockSearchAction? {
    val text = input.trim()
    if (text.isEmpty()) return null
    val address = when {
        explicitScheme.containsMatchIn(text) -> text.toHttpUrlOrNull()
        loopback.containsMatchIn(text) -> "http://$text".toHttpUrlOrNull()
        ipv4.containsMatchIn(text) -> ipv4.find(text)?.groupValues?.get(1)
            ?.takeIf { host -> host.split('.').all { it.toInt() <= 255 } }
            ?.let { "http://$text".toHttpUrlOrNull() }
        domain.containsMatchIn(text) -> "https://$text".toHttpUrlOrNull()
        else -> null
    }
    return if (address != null) DockSearchAction(address, isAddress = true)
    else DockSearchAction(searchUrl.newBuilder().addQueryParameter("q", text).build(), isAddress = false)
}

internal fun dockSearchTerms(input: String): List<String> = input.trim().split(whitespace).filter(String::isNotEmpty)
internal fun matchesDockSearch(terms: List<String>, text: String): Boolean = terms.all { text.contains(it, ignoreCase = true) }
