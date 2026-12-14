import type { AgentConversation } from '../../api/agent-types.ts'

/**
 * Whether a Bot's empty chat should lead back to the Bot's own session, where
 * its conversation from before this chat still is: a Bot used before Bot chats
 * were channels (#5061), or a Task made a Bot (#6996). As on iOS and Android,
 * any message in that session counts. Its last activity is no guide: making a
 * Task a Bot runs a naming turn there after the chat exists. A new Bot greets
 * in its chat, so its chat is not empty and shows no link anyway.
 */
export function hasEarlierBotChat(
  bot: Pick<AgentConversation, 'messageCount'> | undefined,
): boolean {
  return Boolean(bot && bot.messageCount > 0)
}
