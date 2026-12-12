package ai.nuphos.android.ui.chat

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChannelAgent
import androidx.compose.ui.text.input.TextFieldValue

/** Session links only: mentioning a conversation never changes credentials. */
data class SessionMentionSource(
    val teamId: String,
    val excludedSessionId: String? = null,
    /** A chat's own agents: picked by name, as a person is, so the agent knows it was addressed (#6301). */
    val chatAgentIds: Set<String> = emptySet(),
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

    /** What a pick is sent as: a chat's own agent as its `@Name`, any other Bot or Task as its link. */
    fun pickedLink(source: SessionMentionSource, sessionId: String): String? =
        if (sessionId in source.chatAgentIds) null else link(source.teamId, sessionId)

    fun link(teamId: String, sessionId: String): String = ai.nuphos.android.session.ConversationLink(teamId, sessionId).url

    /** The draft as it is sent: each picked `@Title` becomes the link it stands for. */
    fun expand(text: String, links: Map<String, String>): String =
        links.keys.sortedByDescending { it.length }.fold(text) { draft, name -> draft.replace(name, links.getValue(name)) }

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
