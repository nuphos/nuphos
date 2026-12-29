package ai.nuphos.android.ui.chat

import ai.nuphos.android.data.SharingTransport
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.PersonMention
import ai.nuphos.android.model.TeamMember
import androidx.compose.ui.text.input.TextFieldValue

/** Session links only: mentioning a conversation never changes credentials. */
data class SessionMentionSource(
    val teamId: String,
    val excludedSessionId: String? = null,
    /** A chat's own agents: picked by name, as a person is, so the agent knows it was addressed (#6301). */
    val chatAgentIds: Set<String> = emptySet(),
    /** A chat's other people, offered before anything else (#8656). A Task's composer has none. */
    val people: suspend () -> List<TeamMember> = { emptyList() },
    /** Every Bot and Task it may offer, listed before an `@` so typing only filters them. */
    val list: suspend () -> List<AgentConversation>,
)

object SessionMention {
    fun query(text: String): String? {
        val at = text.lastIndexOf('@')
        if (at < 0 || (at > 0 && !text[at - 1].isWhitespace())) return null
        val query = text.substring(at + 1)
        return query.takeIf { it.codePointCount(0, it.length) <= 40 && it.none(Char::isWhitespace) }
    }

    // A trailing mention can only be picked while the caret is at the end.
    // Preserve the IME composition while typing; picking explicitly commits the link.
    fun query(value: TextFieldValue): String? =
        if (!value.selection.collapsed || value.selection.end != value.text.length) null
        else query(value.text)

    fun insert(text: String, link: String): String =
        if (query(text) == null) text else text.substring(0, text.lastIndexOf('@')) + link + " "

    fun results(rows: List<AgentConversation>, source: SessionMentionSource, query: String): List<AgentConversation> =
        rows.filter {
            (it.title.contains(query, ignoreCase = true) || it.firstMessage.contains(query, ignoreCase = true)) &&
                it.sessionId != source.excludedSessionId &&
                (it.teamId == null || it.teamId == source.teamId) &&
                it.isOwner != false && !it.isArchived &&
                it.sessionId.matches(Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,127}"))
        }.distinctBy { it.sessionId }.take(5)

    /** A chat's own agents first, whoever's they are: they are not all in the viewer's chats.
     *  Then the viewer's other Bots and Tasks, without the agents again (#6301). */
    fun chatFirst(agents: List<ChannelAgent>, mine: List<AgentConversation>): List<AgentConversation> {
        val ids = agents.mapTo(mutableSetOf()) { it.sessionId }
        return agents.map { AgentConversation(it.sessionId, title = it.title, agentRuntime = it.provider) } +
            mine.filterNot { it.sessionId in ids }
    }

    /** The chat's people but the viewer, who cannot mention themself, and anyone removed from the team. */
    suspend fun chatPeople(sharing: SharingTransport, viewerId: String?): List<TeamMember> {
        val ids = sharing.read().participants.mapTo(mutableSetOf()) { it.id } - setOfNotNull(viewerId)
        // Most chats are the viewer's own with a Bot: nobody to look up.
        return if (ids.isEmpty()) emptyList() else sharing.members().filter { it.id in ids && !it.isRemoved }
    }

    /** Up to six, as on desktop (composerMention.ts `matchMembers`), beside the five Bots and Tasks of [results]:
     *  neither takes the other's places, and typing reaches whoever is past the sixth. */
    fun people(rows: List<TeamMember>, query: String): List<TeamMember> =
        rows.filter { person -> personName(person).isNotEmpty() &&
            listOf(person.name, person.username, person.email).any { it.contains(query, ignoreCase = true) } }.take(6)

    /** What `@` calls someone: the name the server looks for in a post, so not [TeamMember.displayName]. */
    fun personName(person: TeamMember): String = person.name.ifEmpty { person.email }

    /** The [picked] people whose `@Name` is still in the draft, once each; one deleted from it is not mentioned.
     *  Of two with one name, as many as the draft names, the last picked first. */
    fun mentioned(text: String, picked: List<PersonMention>, links: Map<String, String> = emptyMap()): List<PersonMention> {
        val named = names(links.keys + picked.map { "@" + it.name })?.findAll(text).orEmpty()
            // `@Ann` typed on into `@Annabel` is not Ann, while `@Ann請看` still is.
            .filterNot { match -> match.value.last().isLatinOrDigit() && text.getOrNull(match.range.last + 1)?.isLatinOrDigit() == true }
            .groupingBy { it.value }.eachCount()
        return picked.groupBy { "@" + it.name }.flatMap { (name, people) -> people.takeLast(named[name] ?: 0) }.distinctBy { it.id }
    }

    private fun Char.isLatinOrDigit() = isDigit() || (isLetter() && Character.UnicodeScript.of(code) == Character.UnicodeScript.LATIN)

    /** Finds any of these picks, the longest that fits, so `@Notes` is not found inside `@Notes v2`. */
    private fun names(picks: Set<String>): Regex? =
        if (picks.isEmpty()) null else Regex(picks.sortedByDescending { it.length }.joinToString("|") { Regex.escape(it) })

    /** What a pick is sent as: a chat's own agent as its `@Name`, any other Bot or Task as its link. */
    fun pickedLink(source: SessionMentionSource, sessionId: String): String? =
        if (sessionId in source.chatAgentIds) null else link(source.teamId, sessionId)

    fun link(teamId: String, sessionId: String): String = ai.nuphos.android.session.ConversationLink(teamId, sessionId).url

    /** The draft as it is sent: each picked `@Title` becomes the link it stands for, and a picked person's `@Name` stays. */
    fun expand(text: String, links: Map<String, String>, picked: List<PersonMention> = emptyList()): String =
        names(links.keys + picked.map { "@" + it.name })?.replace(text) { links[it.value] ?: it.value } ?: text

    /** A post as it reads: a bare link to a conversation the viewer knows shows
     *  as its `@Title`, still a link, as desktop shows it as a chip. A link
     *  already in markdown, `[label](link)` or `<link>`, keeps its own text. */
    fun named(text: String, title: (String) -> String?): String = Regex(
        "(?<![(\\[<])" + Regex.escape(ai.nuphos.android.data.NuphosWeb.SITE_URL) +
            "/teams/[a-fA-F0-9]{24}/agent/([A-Za-z0-9][A-Za-z0-9_-]{0,127})",
    ).replace(text) { match ->
        val name = title(match.groupValues[1])?.takeIf { it.isNotEmpty() } ?: return@replace match.value
        "[@${name.replace("[", "\\[").replace("]", "\\]")}](${match.value})"
    }
}
