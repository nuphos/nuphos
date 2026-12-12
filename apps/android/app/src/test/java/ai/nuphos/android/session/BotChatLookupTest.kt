package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationsPage
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.model.ConversationScope
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class BotChatLookupTest {
    /** Each scope's chats served 100 a page, with the reads it was asked for. */
    private class Listing(val mine: List<AgentConversation>, val shared: List<AgentConversation> = emptyList()) {
        val reads = mutableListOf<Pair<ConversationScope, String?>>()
        suspend fun page(scope: ConversationScope, cursor: String?): AgentConversationsPage {
            reads += scope to cursor
            val rows = if (scope == ConversationScope.Mine) mine else shared
            val start = cursor?.toInt() ?: 0
            val end = minOf(start + 100, rows.size)
            return AgentConversationsPage(rows.subList(start, end), nextCursor = end.toString().takeIf { end < rows.size },
                hasMore = end < rows.size)
        }
    }
    private fun chats(count: Int, prefix: String) = (1..count).map { AgentConversation("$prefix-$it", kind = "channel") }
    private fun botChat(id: String, bot: String) = AgentConversation(id, kind = "channel",
        faces = listOf(ChatFace(bot, "Orbit", agent = ChatFace.Agent(avatar = "05-rembrandt"))))

    @Test fun aBotChatPastTheFirst100IsFound() = runBlocking {
        val listing = Listing(chats(150, "chat") + botChat("bot-chat", "bot-a"))
        assertEquals("bot-chat", BotChatLookup.find("bot-a", listing::page)?.sessionId)
        assertEquals(listOf(ConversationScope.Mine to null, ConversationScope.Mine to "100"), listing.reads)
    }

    @Test fun aSharedBotChatIsFoundAfterEveryOwnPage() = runBlocking {
        val listing = Listing(chats(120, "mine"), chats(130, "shared") + botChat("shared-bot-chat", "bot-a"))
        assertEquals("shared-bot-chat", BotChatLookup.find("bot-a", listing::page)?.sessionId)
        assertEquals(listOf(ConversationScope.Mine to null, ConversationScope.Mine to "100",
            ConversationScope.Shared to null, ConversationScope.Shared to "100"), listing.reads)
    }

    @Test fun noneOnlyAfterTheWholeListing() = runBlocking {
        val listing = Listing(chats(250, "mine") + botChat("other", "bot-b"), chats(30, "shared"))
        assertNull(BotChatLookup.find("bot-a", listing::page))
        assertEquals(listOf(ConversationScope.Mine to null, ConversationScope.Mine to "100", ConversationScope.Mine to "200",
            ConversationScope.Shared to null), listing.reads)
    }

    @Test fun aFailedPageThrowsInsteadOfSayingThereIsNone() {
        val listing = Listing(chats(150, "chat") + botChat("bot-chat", "bot-a"))
        val failure = runCatching {
            runBlocking {
                BotChatLookup.find("bot-a") { scope, cursor ->
                    if (cursor != null) throw IllegalStateException("offline") else listing.page(scope, cursor)
                }
            }
        }.exceptionOrNull()
        assertEquals("offline", failure?.message)
    }

    @Test fun aRepeatedCursorEndsThatScope() = runBlocking {
        var reads = 0
        val found = BotChatLookup.find("bot-a") { scope, _ ->
            reads++
            if (scope == ConversationScope.Mine) AgentConversationsPage(chats(100, "loop"), nextCursor = "same", hasMore = true)
            else AgentConversationsPage(listOf(botChat("bot-chat", "bot-a")))
        }
        assertEquals("bot-chat", found?.sessionId)
        assertEquals(3, reads)
    }
}
