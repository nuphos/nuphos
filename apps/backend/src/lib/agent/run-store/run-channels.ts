import { redisEnabled, withRedis } from '@/lib/redis'

import { RUN_KEY_TTL_SEC, streamKey } from './shared'

// The channels whose posts started or were steered into a turn, keyed by its
// stream. A reader finds them through the session's active run, so they stop
// counting the moment the turn ends; the key itself lapses with the stream's.
export const channelsKey = (userId: string, streamId: string) =>
  `${streamKey(userId, streamId)}:channels`

// Written with every turn, so a turn whose set is missing reads as unknown, not as answering no chat.
const WRITTEN = '*'

export async function addRunChannels(
  userId: string,
  streamId: string,
  channelIds: string[],
): Promise<void> {
  if (!redisEnabled()) return
  const key = channelsKey(userId, streamId)

  await withRedis((c) =>
    c
      .pipeline()
      .sadd(key, WRITTEN, ...channelIds)
      .expire(key, RUN_KEY_TTL_SEC)
      .exec(),
  )
}

export async function readRunChannels(userId: string, streamId: string): Promise<string[]> {
  if (!redisEnabled()) return []

  return (await knownRunChannels(userId, streamId)) ?? []
}

/**
 * The turn's channels, or null when the store cannot say: no Redis, a failed read, or a
 * turn whose channels were never written. A guard that must not fail open reads this.
 */
export async function knownRunChannels(userId: string, streamId: string) {
  if (!redisEnabled()) return null
  const members = await withRedis((c) => c.smembers(channelsKey(userId, streamId)))

  return members?.includes(WRITTEN) ? members.filter((id) => id !== WRITTEN) : null
}
