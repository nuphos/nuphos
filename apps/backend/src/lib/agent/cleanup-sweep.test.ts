import { describe, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRedis } from '@/lib/test/doubles/redis'

import { nextSweepDelay, sweepOnOneReplica } from './cleanup-sweep'

useAgentDb({
  agentConversations: (() => ({
    find: () => ({ toArray: async () => [] }),
  })) as never,
})

// Redis SET NX PX, shared by every replica in the test.
const claims = new Map<string, string>()

useRedis({
  redisEnabled: () => true,
  withRedis: (op) =>
    op({
      set: async (key: string, value: string) => {
        await Promise.resolve()
        if (claims.has(key)) return null
        claims.set(key, value)

        return 'OK'
      },
    } as never) as never,
})

describe('sweepOnOneReplica', () => {
  test('two replicas ticking together sweep once', async () => {
    claims.clear()
    expect((await Promise.all([sweepOnOneReplica(), sweepOnOneReplica()])).sort()).toEqual([
      false,
      true,
    ])
    // The next hour, once the claim has expired, sweeps again.
    claims.clear()
    expect(await sweepOnOneReplica()).toBe(true)
  })

  // A deploy starts replicas while the claim of one that is gone still holds; ticking again
  // only an hour later left 1 h 50 min between two sweeps.
  test('a replica refused the hour asks again a minute later, not an hour later', async () => {
    claims.clear()
    expect(await sweepOnOneReplica()).toBe(true)
    expect(await sweepOnOneReplica()).toBe(false)
    expect(nextSweepDelay(false)).toBe(60_000)
    expect(nextSweepDelay(true)).toBe(60 * 60_000)
  })
})
