package ai.nuphos.android.session

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** A Nuphos page a tapped or handed-over link opens in the app, once its workspace is known. */
sealed interface InAppLink {
    val teamId: String
    val url: String

    companion object {
        fun parse(value: String): InAppLink? = ConversationLink.parse(value) ?: BoardLink.parse(value)
        /** Also unwraps the website's envelope. */
        fun parseIncoming(value: String): InAppLink? = ConversationLink.parseIncoming(value) ?: BoardLink.parseIncoming(value)
    }
}

/** Public IDs are destinations only, never credentials. No query parameters are supported. */
data class ConversationLink(override val teamId: String, val conversationId: String) : InAppLink {
    override val url get() = "${ai.nuphos.android.data.NuphosWeb.SITE_URL}/teams/$teamId/agent/$conversationId"

    companion object {
        private val path = Regex("/teams/([a-fA-F0-9]{24})/agent/([A-Za-z0-9][A-Za-z0-9_-]{0,127})/?")
        /** Pages under `/agent/` that are not conversations. */
        internal val agentPages = setOf("memories", "skills", "archived")

        /** The website's desktop-compatible envelope is a destination, never an OAuth callback. */
        fun parseIncoming(value: String): ConversationLink? = runCatching {
            parse(value)?.let { return it }
            val parameters = openEnvelope(value) ?: return null
            val url = parameters["url"] ?: return null
            val destination = parse(url) ?: return null
            if (parameters["path"]?.let { it != URI(url).rawPath } == true) return null
            destination
        }.getOrNull()

        /** The fields of a strict `nuphos://open?url=…&path=…`, decoded once; null for any other link. */
        internal fun openEnvelope(value: String): Map<String, String>? {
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
            return parameters
        }

        fun parse(value: String): ConversationLink? = runCatching {
            val uri = URI(value)
            // The site's own scheme: always https, except a debug build's local http backend.
            val site = URI(ai.nuphos.android.data.NuphosWeb.SITE_URL)
            if (uri.scheme != site.scheme || site.scheme !in setOf("https", "http") || uri.rawAuthority != site.rawAuthority ||
                uri.rawQuery != null || uri.rawFragment != null) return null
            val match = path.matchEntire(uri.rawPath ?: return null) ?: return null
            if (match.groupValues[2] in agentPages) return null
            ConversationLink(match.groupValues[1], match.groupValues[2])
        }.getOrNull()
    }
}

/** One Board of one workspace. As iOS `AppLink`, a bare path counts and a query or fragment changes nothing. */
data class BoardLink(override val teamId: String, val boardId: String) : InAppLink {
    override val url get() = "${ai.nuphos.android.data.NuphosWeb.SITE_URL}/teams/$teamId/boards/$boardId"

    companion object {
        private val path = Regex("/teams/([a-fA-F0-9]{24})/boards/([A-Za-z0-9_-]+)/?")

        fun parse(value: String): BoardLink? = runCatching {
            val uri = URI(value)
            if (!uri.isOnSite()) return null
            path.matchEntire(uri.rawPath ?: return null)?.let { BoardLink(it.groupValues[1], it.groupValues[2]) }
        }.getOrNull()

        /** The envelope's `path`, which carries the page's query and fragment, must name the same Board. */
        fun parseIncoming(value: String): BoardLink? = parse(value) ?: runCatching {
            val parameters = ConversationLink.openEnvelope(value) ?: return null
            val destination = parse(parameters["url"] ?: return null)
            destination.takeIf { parameters["path"]?.let { path -> parse(path) != destination } != true }
        }.getOrNull()
    }
}

/** Whether this is a bare path, or an address on exactly the site this app is signed in to. */
private fun URI.isOnSite(): Boolean {
    val site = URI(ai.nuphos.android.data.NuphosWeb.SITE_URL)
    return (scheme == null && rawAuthority == null) || (scheme == site.scheme && rawAuthority == site.rawAuthority)
}

/** Computers & runtimes of one team, or one computer's screen there. */
data class ComputersLink(val teamId: String, val deviceId: String? = null) {
    val url get() = "${ai.nuphos.android.data.NuphosWeb.SITE_URL}/teams/$teamId/" + (deviceId?.let { "desktop/$it" } ?: "agents")

    companion object {
        private val path = Regex("/teams/([a-fA-F0-9]{24})/(?:agents|desktop/([A-Za-z0-9_-]{1,128}))/?")

        fun parse(value: String): ComputersLink? = runCatching {
            val uri = URI(value)
            val site = URI(ai.nuphos.android.data.NuphosWeb.SITE_URL)
            if (uri.scheme != site.scheme || uri.rawAuthority != site.rawAuthority ||
                uri.rawQuery != null || uri.rawFragment != null) return null
            val match = path.matchEntire(uri.rawPath ?: return null) ?: return null
            ComputersLink(match.groupValues[1], match.groupValues[2].ifEmpty { null })
        }.getOrNull()

        /** Also unwraps the website's envelope. */
        fun parseIncoming(value: String): ComputersLink? =
            parse(value) ?: runCatching { ConversationLink.openEnvelope(value)?.get("url")?.let(::parse) }.getOrNull()
    }
}

/**
 * A Nuphos Cloud team page this app has no screen for, such as a design. The browser cannot show it
 * either: the website hands it straight back to the app. A link in a section with a screen here is never
 * one of these, whatever its query or fragment, even when a tap cannot open that screen yet. The sections
 * are the ones in Desktop's `appRoutes.ts`; a screen added to this app belongs in the lists below.
 */
object ComputerPage {
    private val path = Regex("/teams/[a-fA-F0-9]{24}/([^/]+)(?:/(.*))?")
    /** `agents` is Runtimes, and `triggers` and `schedule` are older addresses of the Inbox. */
    private val sectionsWithScreens = setOf("agents", "boards", "chats", "connectors", "desktop", "inbox", "plans", "schedule", "triggers")
    /** `integrations`, and Settings with no page, are older addresses of Connectors. */
    private val settingsWithScreens = setOf("", "integrations", "members")

    /** [value] is a page's full address or its bare path. */
    fun matches(value: String): Boolean = runCatching {
        if (!ai.nuphos.android.data.BackendOrigin.isCloud()) return false
        val uri = URI(value)
        if (!uri.isOnSite()) return false
        val (section, rest) = path.matchEntire(uri.rawPath ?: return false)?.destructured ?: return false
        when (section) {
            // These sit beside the Tasks without being one. Only Archived has a screen here.
            "agent" -> rest.removeSuffix("/") in ConversationLink.agentPages - "archived"
            "settings" -> rest.substringBefore('/') !in settingsWithScreens
            else -> section !in sectionsWithScreens
        }
    }.getOrDefault(false)

    /** Also unwraps the website's envelope. Only a message follows, so its `path` field needs no check. */
    fun matchesIncoming(value: String): Boolean = matches(value) ||
        runCatching { ConversationLink.openEnvelope(value)?.get("url")?.let(::matches) }.getOrNull() == true
}

/** A new tap supersedes an older one. Completion of an old request cannot consume a new tap. */
class PendingConversationLink {
    data class Request(val sequence: Long, val destination: InAppLink)
    private var sequence = 0L
    private val mutable = MutableStateFlow<Request?>(null)
    val value = mutable.asStateFlow()
    fun clear() { sequence++; mutable.value = null }
    fun offer(destination: InAppLink) { mutable.value = Request(++sequence, destination) }
    fun restore(url: String?) {
        if (mutable.value == null) url?.let(InAppLink::parse)?.let(::offer)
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
