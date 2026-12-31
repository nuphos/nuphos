import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { peerEnv, withClientIpSource } from '@/lib/test/client-peer'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'
import { createCliAuthRoutes } from '@/routes/cli-auth'

import type { real as realRedis } from '@/lib/test/doubles/redis'

// Run with: cd apps/backend && bun test src/routes/cli-auth.test.ts
//
// The resolver's own tests cover which address it picks. This one goes through
// the route, with no resolver stub, to show what that address is *for*: the
// per-IP limit on `POST /auth/device`. Two requests from the same connection
// that rotate forwarding headers must still spend one bucket.

// The route's default quota is the real `redisQuota`, so one `eval` is all it
// needs from Redis: a fixed-window counter over a map, as its script keeps it.
// Nothing about the quota is stubbed; only the datastore behind it is.
const counts = new Map<string, number>()
const fakeRedis = {
  eval: (_script: string, _keys: number, key: string, limit: number) => {
    const count = counts.get(key) ?? 0

    if (count >= limit) return Promise.resolve(0)
    counts.set(key, count + 1)

    return Promise.resolve(1)
  },
}

useRedis({
  redisEnabled: () => true,
  withRedis: (op) =>
    op(fakeRedis as unknown as Parameters<Parameters<typeof realRedis.withRedis>[0]>[0]),
})

const inserted: unknown[] = []

useDb({
  db: () => ({
    collection: () => ({
      insertOne: (doc: unknown) => {
        inserted.push(doc)

        return Promise.resolve({ insertedId: 'device-login' })
      },
    }),
  }),
})

const app = new Hono().onError(errorHandler).route('/auth', createCliAuthRoutes())

/** One `POST /auth/device` from `peer`, carrying whatever headers the caller wrote. */
const post = (headers: Record<string, string>, peer?: string) =>
  app.request('/auth/device', { method: 'POST', headers }, peer ? peerEnv(peer) : {})

const errorCode = (response: Response) =>
  response
    .clone()
    .json()
    .then((body) => (body as { error?: { code?: string } }).error?.code)

beforeEach(() => {
  counts.clear()
  inserted.length = 0
})

describe('POST /auth/device limits by the resolved client, not by a header', () => {
  test('one connection rotating forged headers shares one bucket, and the 21st call is refused', async () => {
    const statuses: number[] = []
    let lastResponse: Response | undefined

    // Same connection (one peer) for every call; a different forged address each
    // time. Under the default `socket` source neither header is read.
    for (let call = 0; call < 21; call++) {
      lastResponse = await post(
        {
          'CF-Connecting-IP': `192.0.2.${String(call + 1)}`,
          'X-Forwarded-For': `198.51.100.${String(call + 1)}`,
        },
        '203.0.113.7',
      )
      statuses.push(lastResponse.status)
    }

    // The route's own limit is 20 an hour; the 21st is over it.
    expect(statuses.slice(0, 20)).toEqual(Array.from({ length: 20 }, () => 200))
    expect(statuses[20]).toBe(429)
    expect(await errorCode(lastResponse!)).toBe('rate_limited')
    // Every call was charged to the same key, and the refused one stored nothing.
    expect(counts.size).toBe(1)
    expect(inserted).toHaveLength(20)
  })

  test('under forwarded:1 a different proxy-appended hop gets its own bucket', async () => {
    // Behind one proxy: it appends the address it accepted, so the right-most
    // entry is the real client and a forged left-hand entry is ignored.
    await withClientIpSource({ kind: 'forwarded', hops: 1 }, async () => {
      const first = await post({ 'X-Forwarded-For': '192.0.2.1, 203.0.113.7' })
      const sameClientForgedLeft = await post({ 'X-Forwarded-For': '192.0.2.9, 203.0.113.7' })
      const otherClient = await post({ 'X-Forwarded-For': '203.0.113.8' })

      expect([first.status, sameClientForgedLeft.status, otherClient.status]).toEqual([
        200, 200, 200,
      ])
      // Two buckets: one per real client. Rotating the left-hand entry split
      // nothing off, and the second client was not charged to the first.
      expect(counts.size).toBe(2)
    })
  })
})
