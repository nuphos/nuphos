// Moving waiting messages within a session's queue.

import { config } from '@/config'

import { localQueues, pendingKey, tryRedis } from './pending-messages'

/**
 * Run these waiting messages in this order, in the places they hold: they swap
 * among themselves and every other message stays where it is. False when one is
 * not waiting any more, or an id repeats; nothing changes then. Redis does it in
 * one step, so a take racing it removes a message by its own value either way.
 */
export async function reorderPendingUserMessages(
  userId: string,
  sessionId: string,
  ids: readonly string[],
): Promise<boolean> {
  if (new Set(ids).size !== ids.length) return false
  const key = pendingKey(userId, sessionId)

  if (!config.redis.enabled) {
    const queue = localQueues.get(key) ?? []
    const byId = new Map(queue.map((message) => [message.id, message]))
    const places = queue.flatMap((message, index) => (ids.includes(message.id) ? [index] : []))

    if (places.length !== ids.length || !ids.every((id) => byId.has(id))) return false
    const next = [...queue]

    for (const [i, place] of places.entries()) next[place] = byId.get(ids[i]!)!
    localQueues.set(key, next)

    return true
  }

  return (
    (await tryRedis((c) =>
      c.eval(
        `
          local items = redis.call('LRANGE', KEYS[1], 0, -1)
          local wanted = {}
          for _, id in ipairs(ARGV) do wanted[id] = true end
          local places, raws = {}, {}
          for i, raw in ipairs(items) do
            local ok, item = pcall(cjson.decode, raw)
            if ok and type(item) == 'table' and wanted[item.id] then
              places[#places + 1] = i - 1
              raws[item.id] = raw
            end
          end
          if #places ~= #ARGV then return 0 end
          for i, id in ipairs(ARGV) do
            if not raws[id] then return 0 end
            redis.call('LSET', KEYS[1], places[i], raws[id])
          end
          return 1
        `,
        1,
        key,
        ...ids,
      ),
    )) === 1
  )
}
