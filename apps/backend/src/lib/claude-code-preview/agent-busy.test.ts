import { describe, expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { createRedisPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { useLocalRuntimeCatalog } from '@/lib/test/doubles/local-runtime-catalog'
import { useRedis } from '@/lib/test/doubles/redis'

import { agentBusy } from './computer-update'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/agent-busy.test.ts

let readable = true

useRedis({
  withRedis: async <T>() => (readable ? ([null] as T) : null),
})
// As for a computer that is away: its presence is read, and there is nothing to connect to.
useLocalRuntimeCatalog({
  resolveLocalRuntimeEndpoint: async () => {
    await createRedisPresenceStore().get('u1', 'pc-1')
    throw new Error('runtime_offline')
  },
})

const agent = localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'claude-code' })

describe('whether an agent is mid-turn', () => {
  test('one that cannot be reached is idle', async () => {
    readable = true
    expect(await agentBusy('t1', agent, 'u1')).toBe(false)
  })

  test('one whose presence cannot be read is not called idle', async () => {
    readable = false
    expect(await agentBusy('t1', agent, 'u1')).toBe(true)
  })
})
