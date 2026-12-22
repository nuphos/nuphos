// A card Nuphos shows itself has no runtime callback for its answer, and the runtime lists only
// requests still pending: an answer that comes before the pause watcher's next look would never
// move the turn. So the card lists its wait here until it returns, and the watcher follows it.
import { withRedis } from '@/lib/redis'

import type { PreviewWait } from './decision-waiter'

const OWN_CARD_TTL_S = 6 * 60 * 60
const localCards = new Map<string, Set<string>>()
const cardsKey = (userId: string, sessionId: string) => `openab:own-cards:${userId}:${sessionId}`

/** Lists a card's wait for the turn's watcher, and returns what takes it off again. */
export async function listOwnCard(wait: PreviewWait): Promise<() => Promise<void>> {
  const key = cardsKey(wait.userId, wait.sessionId)
  const member = JSON.stringify(wait)
  const local = localCards.get(key) ?? new Set<string>()

  local.add(member)
  localCards.set(key, local)
  await withRedis(async (redis) => {
    await redis.sadd(key, member)
    await redis.expire(key, OWN_CARD_TTL_S)
  })

  return async () => {
    localCards.get(key)?.delete(member)
    await withRedis((redis) => redis.srem(key, member))
  }
}

/** A conversation's cards that wait, or were answered and have not returned yet. */
export async function listedOwnCards(userId: string, sessionId: string): Promise<PreviewWait[]> {
  const key = cardsKey(userId, sessionId)
  const members =
    (await withRedis((redis) => redis.smembers(key))) ?? Array.from(localCards.get(key) ?? [])

  return members.map((member) => JSON.parse(member) as PreviewWait)
}

export function resetOwnCards(): void {
  localCards.clear()
}
