import type { AgentConversation } from './db/shared'

/** Enough for the rows the sidebars keep polling; an entry holds previews, not transcripts. */
const LIMIT = 20_000

type Chat = Pick<AgentConversation, 'sessionId' | 'userId' | 'transcriptUpdatedAt'>

/**
 * `read` asked once per state of a chat's messages: kept until `transcriptUpdatedAt`,
 * which every write to them moves, moves. `read` must depend on the messages alone.
 */
export function perTranscript<T>(read: (chat: Chat) => Promise<T>) {
  // One entry a chat, so a state it has left does not stay in memory.
  const kept = new Map<string, { stamp: number; value: T }>()

  return async (chat: Chat): Promise<T> => {
    // Nothing to tell two states apart by, so nothing is kept.
    if (!chat.transcriptUpdatedAt) return await read(chat)
    const key = JSON.stringify([chat.sessionId, chat.userId])
    const stamp = chat.transcriptUpdatedAt.getTime()
    let entry = kept.get(key)

    if (entry?.stamp !== stamp) entry = { stamp, value: await read(chat) }
    // Back to the end, so the eviction below drops the longest unasked.
    kept.delete(key)
    kept.set(key, entry)
    if (kept.size > LIMIT) {
      const [oldest] = kept.keys()

      kept.delete(oldest!)
    }

    return entry.value
  }
}
