import { describe, expect, test } from 'bun:test'

import { useRedis } from '@/lib/test/doubles/redis'

import {
  createMemoryPresenceStore,
  createRedisPresenceStore,
  publishAtOnce,
  RUNTIME_PRESENCE_TTL_SEC,
} from './presence'

import type { LocalRuntimeStatus } from './protocol'

const stored = new Map<string, string>()
const calls: string[][] = []
let stalled = false

useRedis({
  redisEnabled: () => true,
  withRedis: async (op) =>
    stalled
      ? null
      : op({
          mget: (keys: string[]) => {
            calls.push(keys)

            return Promise.resolve(keys.map((key) => stored.get(key) ?? null))
          },
        } as never),
})

const key = (deviceId: string) => `agent:device:runtime:presence:u1:${deviceId}`

describe('redis presence store', () => {
  test('reads issued together share one MGET', async () => {
    stalled = false
    calls.length = 0
    stored.set(key('d1'), JSON.stringify({ conn: 'c1', seenAt: 1 }))
    stored.set(key('d3'), JSON.stringify({ conn: 'c3', seenAt: 3 }))
    const store = createRedisPresenceStore()

    const read = await Promise.all(['d1', 'd2', 'd3'].map((d) => store.get('u1', d)))

    expect(read.map((p) => p?.conn ?? null)).toEqual(['c1', null, 'c3'])
    expect(calls).toEqual([[key('d1'), key('d2'), key('d3')]])

    // A later read is a new batch.
    expect((await store.get('u1', 'd1'))?.conn).toBe('c1')
    expect(calls).toHaveLength(2)
  })

  test('one computer read many times at once is asked for once', async () => {
    stalled = false
    calls.length = 0
    stored.set(key('d1'), JSON.stringify({ conn: 'c1', seenAt: 1 }))
    stored.set(key('d3'), JSON.stringify({ conn: 'c3', seenAt: 3 }))
    const store = createRedisPresenceStore()

    const read = await Promise.all(['d1', 'd3', 'd1', 'd1', 'd3'].map((d) => store.get('u1', d)))

    expect(read.map((p) => p?.conn ?? null)).toEqual(['c1', 'c3', 'c1', 'c1', 'c3'])
    expect(calls).toEqual([[key('d1'), key('d3')]])
  })

  test('a timed-out batch reads as absent for every caller', async () => {
    stalled = true
    const store = createRedisPresenceStore()

    expect(await Promise.all([store.get('u1', 'd1'), store.get('u1', 'd3')])).toEqual([null, null])
  })
})

describe('memory presence store', () => {
  test('reclaims expired presence but does not replace another live connection', async () => {
    let now = 1
    const store = createMemoryPresenceStore(() => now)

    await store.claim('u1', 'd1', 'c1')
    now += RUNTIME_PRESENCE_TTL_SEC * 1000
    expect(await store.put('u1', 'd1', { conn: 'c1', seenAt: now })).toBe(true)
    expect((await store.get('u1', 'd1'))?.conn).toBe('c1')
    await store.claim('u1', 'd1', 'c2')
    expect(await store.put('u1', 'd1', { conn: 'c1', seenAt: now })).toBe(false)
  })
})

describe('publishAtOnce', () => {
  test('publishes immediately when an added instance recovers from a failed model catalog', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const base = {
      instanceId: id,
      provider: 'codex' as const,
      label: 'Work',
      state: 'ready' as const,
      cli: { installed: true, loggedIn: true },
    }
    const failed: LocalRuntimeStatus = {
      agents: {},
      instances: [
        { ...base, models: { models: [], defaultModel: '', controls: {}, failed: true } },
      ],
    }
    const recovered: LocalRuntimeStatus = {
      agents: {},
      instances: [
        {
          ...base,
          models: { models: [{ id: 'm1', name: 'Model 1' }], defaultModel: 'm1', controls: {} },
        },
      ],
    }

    expect(publishAtOnce(failed, recovered)).toBe(true)
    expect(publishAtOnce(recovered, recovered)).toBe(false)
  })
})
