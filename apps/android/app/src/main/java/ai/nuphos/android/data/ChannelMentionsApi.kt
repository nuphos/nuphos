package ai.nuphos.android.data

import ai.nuphos.android.vault.TeamEnvelope
import kotlinx.serialization.Serializable

/** A chat or shared Bot or Task where someone @mentioned the viewer; the server keeps one per conversation. */
@Serializable
data class ChannelMention(
    val channelId: String,
    /** `channel` for a chat, `agent` for a shared Bot or Task. */
    val kind: String = "",
    val title: String = "",
    /** The message that mentions the viewer: a tap opens the conversation there. */
    val messageId: String = "",
    /** When it was sent, ISO 8601. */
    val at: String = "",
    /** Someone added the viewer there: announced with a notification, never listed. */
    val invited: Boolean = false,
    val sender: Sender? = null,
    val text: String = "",
) {
    @Serializable
    data class Sender(
        val name: String,
        /** `agent` for a Bot or a Task. */
        val type: String = "user",
        val id: String = "",
    )

    /** Where, and what was said. An encrypted team's words arrive sealed; they are left out rather than shown sealed. */
    val place: String get() = title.takeUnless(TeamEnvelope::isEnvelope).orEmpty()
    val preview: String get() = text.takeUnless(TeamEnvelope::isEnvelope).orEmpty()
}

object ChannelMentionsApi {
    @Serializable
    private data class Listing(val mentions: List<ChannelMention>)

    /** The mentions the Inbox lists, newest first. */
    fun listed(json: String): List<ChannelMention> =
        Http.json.decodeFromString<Listing>(json).mentions.filterNot { it.invited }

    suspend fun list(token: String, team: String): List<ChannelMention> =
        listed(AgentChatApi.send("GET", "agent/channels/mentions", token, listOf("teamId" to team)))
}
