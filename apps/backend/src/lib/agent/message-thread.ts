import type { MessageMetadata } from './message-metadata'

/** Preserve the topic on inbound posts and on the replies the bridge delivered. */
export function messageThread(m: Partial<MessageMetadata>) {
  const { telegramThreadId, slackThreadTs } = m

  if (
    (m.source === 'telegram' || (m.source === 'agent.thread' && m.sender?.type === 'agent')) &&
    typeof telegramThreadId === 'number' &&
    Number.isSafeInteger(telegramThreadId) &&
    telegramThreadId > 0
  )
    return { telegramThreadId }
  if (m.source === 'slack' && typeof slackThreadTs === 'string' && /^\d+\.\d+$/.test(slackThreadTs))
    return { slackThreadTs }

  return {}
}
