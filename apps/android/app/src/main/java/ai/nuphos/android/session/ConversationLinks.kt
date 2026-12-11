package ai.nuphos.android.session

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Public IDs are destinations only, never credentials. No query parameters are supported. */
data class ConversationLink(val teamId: String, val conversationId: String) {
    val url get() = "${ai.nuphos.android.data.NuphosWeb.SITE_URL}/teams/$teamId/agent/$conversationId"

    companion object {
        private val path = Regex("/teams/([a-fA-F0-9]{24})/agent/([A-Za-z0-9][A-Za-z0-9_-]{0,127})/?")
        /** The website's desktop-compatible envelope is a destination, never an OAuth callback. */
        fun parseIncoming(value: String): ConversationLink? = runCatching {
            parse(value)?.let { return it }
            if (value.length > 4096) return null
            val envelope = URI(value)
            if (envelope.scheme != "nuphos" || envelope.rawAuthority != "open" ||
                !envelope.rawPath.isNullOrEmpty() || envelope.rawFragment != null) return null
            val fields = (envelope.rawQuery ?: return null).split('&')
            if (fields.size !in 1..2) return null
            val parameters = mutableMapOf<String, String>()
            for (field in fields) {
                val separator = field.indexOf('=')
                if (separator < 1) return null
                val key = field.substring(0, separator)
                if (key !in setOf("url", "path") || key in parameters) return null
                // Decode the outer query exactly once. The strict HTTPS parser never decodes paths.
                parameters[key] = URLDecoder.decode(field.substring(separator + 1), StandardCharsets.UTF_8.name())
            }
            val url = parameters["url"] ?: return null
            val destination = parse(url) ?: return null
            if (parameters["path"]?.let { it != URI(url).rawPath } == true) return null
            destination
        }.getOrNull()

        fun parse(value: String): ConversationLink? = runCatching {
            val uri = URI(value)
            // The site's own scheme: always https, except a debug build's local http backend.
            val site = URI(ai.nuphos.android.data.NuphosWeb.SITE_URL)
            if (uri.scheme != site.scheme || site.scheme !in setOf("https", "http") || uri.rawAuthority != site.rawAuthority ||
                uri.rawQuery != null || uri.rawFragment != null) return null
            val match = path.matchEntire(uri.rawPath ?: return null) ?: return null
            ConversationLink(match.groupValues[1], match.groupValues[2])
        }.getOrNull()
    }
}

/** A new tap supersedes an older one. Completion of an old request cannot consume a new tap. */
class PendingConversationLink {
    data class Request(val sequence: Long, val destination: ConversationLink)
    private var sequence = 0L
    private val mutable = MutableStateFlow<Request?>(null)
    val value = mutable.asStateFlow()
    fun clear() { sequence++; mutable.value = null }
    fun offer(destination: ConversationLink) { mutable.value = Request(++sequence, destination) }
    fun restore(url: String?) {
        if (mutable.value == null) url?.let(ConversationLink::parse)?.let(::offer)
    }
    fun complete(request: Request): Boolean {
        if (mutable.value != request) return false
        mutable.value = null
        return true
    }
}

/**
 * Fresh membership and detail reads precede workspace changes and navigation.
 * The detail comes back too, so the caller opens a chat or a Task by its kind, never one then the other.
 */
class ConversationLinkAccess<T, D>(
    private val memberships: suspend () -> List<T>,
    private val teamId: (T) -> String,
    private val conversation: suspend (ConversationLink) -> D,
) {
    suspend fun resolve(destination: ConversationLink, isCurrent: () -> Boolean = { true }): Triple<List<T>, T, D>? {
        if (!isCurrent()) return null
        val teams = memberships()
        if (!isCurrent()) return null
        val team = teams.firstOrNull { teamId(it) == destination.teamId } ?: return null
        val detail = conversation(destination)
        if (!isCurrent()) return null
        return Triple(teams, team, detail)
    }
}
