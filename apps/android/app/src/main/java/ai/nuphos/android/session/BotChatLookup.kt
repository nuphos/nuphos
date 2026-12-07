package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationsPage
import ai.nuphos.android.model.ConversationScope

/**
 * A Bot's 1:1 chat from every page of the viewer's own and shared chats, as iOS looks before making
 * one (#6064). `channels` holds only the first 100 of each, so a Bot missing from it may still have
 * a chat; a page that can't be read throws rather than saying there is none.
 */
internal object BotChatLookup {
    suspend fun find(botId: String, list: suspend (ConversationScope, String?) -> AgentConversationsPage): AgentConversation? {
        for (scope in listOf(ConversationScope.Mine, ConversationScope.Shared)) {
            val cursors = mutableSetOf<String>()
            var cursor: String? = null
            do {
                val page = list(scope, cursor)
                page.conversations.firstOrNull { it.botId == botId }?.let { return it }
                cursor = page.nextCursor?.takeIf { page.hasMore && cursors.add(it) }
            } while (cursor != null)
        }
        return null
    }
}
