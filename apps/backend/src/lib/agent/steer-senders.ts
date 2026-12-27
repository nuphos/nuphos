import { redisEnabled, withRedis } from '@/lib/redis'

import { parseMessageMetadata } from './message-metadata'

import type { MessageMetadata } from './message-metadata'

// The runtime echoes a steer back as only its id and text, possibly to another
// replica than the one that sent it. So the sender goes on record by that id
// when the steer is sent, and the turn's receipt reads it back. An encrypted
// team's steer also records its text and file names: the echo of an empty one is
// another block of the prompt, and sealed text cannot name its files.
const TTL_SEC = 10 * 60
const key = (sessionId: string, messageId: string) =>
  `atlas:agent-steer-sender:${sessionId}:${messageId}`

type SteerRecord = { metadata?: MessageMetadata; fileNames?: string[]; text?: string }
const local = new Map<string, SteerRecord>()

export async function recordSteerSender(
  sessionId: string,
  messageId: string,
  metadata: MessageMetadata,
  fileNames?: string[],
  text?: string,
): Promise<void> {
  const record = { metadata, text, ...(fileNames?.length ? { fileNames } : {}) }

  if (!redisEnabled()) {
    local.set(key(sessionId, messageId), record)

    return
  }
  await withRedis((c) => c.set(key(sessionId, messageId), JSON.stringify(record), 'EX', TTL_SEC))
}

export async function takeSteerSender(sessionId: string, messageId: string): Promise<SteerRecord> {
  if (!redisEnabled()) {
    const record = local.get(key(sessionId, messageId))

    local.delete(key(sessionId, messageId))

    return record ?? {}
  }
  const raw = await withRedis((c) => c.get(key(sessionId, messageId)))

  try {
    if (!raw) return {}
    const { metadata, fileNames, text } = JSON.parse(raw) as SteerRecord

    return { metadata: parseMessageMetadata(metadata), fileNames, text }
  } catch {
    return {}
  }
}
