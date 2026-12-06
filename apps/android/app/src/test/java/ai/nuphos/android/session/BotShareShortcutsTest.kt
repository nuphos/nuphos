package ai.nuphos.android.session

import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.model.AgentConversation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which shortcut opens which Bot (#5751), as iOS resolves a share-sheet suggestion. */
class BotShareShortcutsTest {
    private val bot = AgentConversation(sessionId = "bot-scout", title = "Scout", avatar = "05-rembrandt")
    private val task = AgentConversation(sessionId = "task-1", title = "Fix login")
    private val chat = AgentConversation(sessionId = "chat-1", title = "Release", kind = "channel", avatar = "05-rembrandt")
    private val bots = listOf(bot, task, chat)

    @Test fun aShortcutIdNamesItsBot() {
        assertEquals("bot:bot-scout", BotShareShortcuts.id("bot-scout"))
        assertEquals("bot-scout", BotShareShortcuts.botId(BotShareShortcuts.id("bot-scout")))
    }

    @Test fun anythingElseNamesNoBot() {
        assertNull(BotShareShortcuts.botId(null))
        assertNull(BotShareShortcuts.botId(""))
        assertNull(BotShareShortcuts.botId("bot:"))
        assertNull("Another app's or a notification's shortcut", BotShareShortcuts.botId("bot-scout"))
    }

    @Test fun onlyOneOfTheViewersBotsOpens() {
        assertEquals(bot, BotShareShortcuts.bot("bot-scout", bots))
        assertNull("A Task opens New task", BotShareShortcuts.bot("task-1", bots))
        assertNull("A chat opens New task", BotShareShortcuts.bot("chat-1", bots))
        assertNull("A Bot of another workspace or account", BotShareShortcuts.bot("bot-gone", bots))
        assertNull(BotShareShortcuts.bot(null, bots))
    }

    @Test fun aShortcutOpensItsChatOnTheSelectedServer() {
        val team = "69e989027ab63e8d6a0ffcb6"
        try {
            for (origin in listOf(BackendOrigin.DEFAULT, "https://nuphos.example.test:8443")) {
                BackendOrigin.select(origin)
                assertEquals(origin, ConversationLink(team, "chat-1"), ConversationLink.parseIncoming(BotShareShortcuts.chatLink(team, "chat-1")))
            }
        } finally { BackendOrigin.select(BackendOrigin.DEFAULT) }
    }
}
