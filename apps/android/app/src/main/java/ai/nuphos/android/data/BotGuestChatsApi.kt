package ai.nuphos.android.data

import kotlinx.serialization.Serializable

/** A chat a Bot is in without its owner, for the owner to read (#5683). */
@Serializable
data class BotGuestChat(
    val sessionId: String,
    val group: Boolean = false,
    val title: String? = null,
    val user: User,
    val botToBot: Boolean = false,
    val bots: List<String> = emptyList(),
) {
    @Serializable
    data class User(val name: String)

    /** The Bots when they talk to each other, a group chat's name, else the teammate, as on Desktop. */
    val label: String get() = when {
        botToBot -> bots.joinToString(" & ")
        group && !title.isNullOrEmpty() -> title
        else -> user.name
    }
}

@Serializable
data class GuestChatMessage(val index: Int, val sender: Sender? = null, val sentAt: String? = null, val text: String) {
    @Serializable
    data class Sender(val type: String, val id: String, val name: String)
}

object BotGuestChatsApi {
    @Serializable
    private data class Chats(val chats: List<BotGuestChat>)

    @Serializable
    private data class Messages(val messages: List<GuestChatMessage>)

    suspend fun list(token: String, team: String, bot: String): List<BotGuestChat> = Http.json.decodeFromString<Chats>(
        AgentChatApi.send("GET", "agent/conversations/$bot/guest-chats", token, listOf("teamId" to team))).chats

    suspend fun messages(token: String, team: String, bot: String, chat: String): List<GuestChatMessage> =
        Http.json.decodeFromString<Messages>(AgentChatApi.send("GET", "agent/conversations/$bot/guest-chats/$chat", token,
            listOf("teamId" to team))).messages
}
