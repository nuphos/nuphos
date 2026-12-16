import type { AgentConversation } from './db'
import type { MessageMetadata } from './message-metadata'

/**
 * An agent's channel post where the channel's people are in Slack or
 * Telegram: a message there. Returns the post's id for the record.
 */
export async function externalPost(
  channel: AgentConversation,
  agent: Pick<AgentConversation, 'sessionId'>,
  text: string,
  files: object[],
  quote: MessageMetadata['replyTo'],
  /** Open a thread under the message answered when it is in the channel itself. */
  inThread = false,
): Promise<{ id: string; telegramThreadId?: number }> {
  // Lazy so importing this does not pull in either client.
  if (channel.external === 'telegram') {
    const { postToTelegram } = await import('@/lib/telegram/external-chat-post')

    return await postToTelegram(
      { sessionId: channel.sessionId, userId: channel.userId, senderId: agent.sessionId },
      text,
      files,
      quote,
      channel.agentReadIndex?.[agent.sessionId],
    )
  }
  if (files.length > 0) throw new Error('Files cannot be posted to a Slack channel yet.')
  const { postToSlack } = await import('@/lib/slack/external-chat-post')

  return { id: await postToSlack(channel, agent, text, quote, inThread) }
}
