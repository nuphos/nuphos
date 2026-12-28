import type { AgentConversation } from './db/shared'

/** Enough for the rows the sidebars keep polling; an entry holds previews, not transcripts. */
const LIMIT = 20_000

type Chat = Pick<AgentConversation, 'sessionId' | 'userId' | 'transcriptUpdatedAt'>

/**
 * `read` asked once per state of a chat's messages: the conversation list is polled
 * every few seconds, and every write to the messages moves `transcriptUpdatedAt`,
 * so a row whose stamp is unchanged has nothing new to read. `read` must depend on
 * the messages alone.
 */
export function perTranscript<T>(read: (chat: Chat) => Promise<T>) {
  const kept = new Map<string, { value: T }>()

  return async (chat: Chat): Promise<T> => {
    // Nothing to tell two states apart by, so nothing is kept.
    if (!chat.transcriptUpdatedAt) return await read(chat)
    const key = JSON.stringify([chat.sessionId, chat.userId, chat.transcriptUpdatedAt])
    const hit = kept.get(key) ?? { value: await read(chat) }

    // Back to the end, so the eviction below drops the longest unasked.
    kept.delete(key)
    kept.set(key, hit)
    if (kept.size > LIMIT) kept.delete(kept.keys().next().value!)

    return hit.value
  }
}
