// The instance lock across replicas: a Redis key taken with a token, freed only by its holder.
import { beforeEach, describe, expect, test } from 'bun:test'

import { useRedis } from '@/lib/test/doubles/redis'

const store = new Map<string, string>()

useRedis({
  redisEnabled: () => true,
  getRedis: () =>
    ({
      set: async (key: string, value: string) => {
        if (store.has(key)) return null
        store.set(key, value)

        return 'OK'
      },
      // The release script: delete only while the key still holds the caller's token.
      eval: async (_script: string, _keys: number, key: string, token: string) => {
        if (store.get(key) !== token) return 0
        store.delete(key)

        return 1
      },
    }) as never,
})

const { withComposioInstanceLock } = await import('./composio-instance')
const binding = { event: 'gmail.new_message', connectedAccountId: 'ca_1', config: {} } as const

beforeEach(() => store.clear())

describe('withComposioInstanceLock across replicas', () => {
  test('holds the shared key while the body runs and frees it after', async () => {
    let held = 0

    await withComposioInstanceLock(binding, async () => {
      held = store.size
    })
    expect(held).toBe(1)
    expect(store.size).toBe(0)
  })

  test('a body that outlived its key does not free the lock another replica took since', async () => {
    await withComposioInstanceLock(binding, async () => {
      // The key expired and another replica took it.
      const [key] = [...store.keys()]

      store.set(key!, 'other-replica')
    })
    expect([...store.values()]).toEqual(['other-replica'])
  })
})
