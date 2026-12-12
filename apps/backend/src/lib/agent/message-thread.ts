import type { MessageMetadata } from './message-metadata'

/** Only the bridge that supplied a post can set its thread. */
export function messageThread(m: Partial<MessageMetadata>) {
  const { telegramThreadId, slackThreadTs } = m

  if (
    m.source === 'telegram' &&
    typeof telegramThreadId === 'number' &&
    Number.isSafeInteger(telegramThreadId) &&
    telegramThreadId > 0
  )
    return { telegramThreadId }
  if (m.source === 'slack' && typeof slackThreadTs === 'string' && /^\d+\.\d+$/.test(slackThreadTs))
    return { slackThreadTs }

  return {}
}
