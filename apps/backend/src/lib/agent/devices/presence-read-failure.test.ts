import { beforeEach, expect, test } from 'bun:test'

import { useLocalRuntimePresence } from '@/lib/test/doubles/local-runtime-presence'
import { useRedis } from '@/lib/test/doubles/redis'

import { createRedisPresenceStore, runtimePresenceStore } from './local-runtime/presence'
import { settleIfConnected } from './pending-removals'
import { requestAgentReset } from './pending-resets'
import { presenceAlertDeps, presenceChanged } from './presence-alerts'

import type { PendingRemoval, PendingReset } from './agent-registry'
import type { PendingRemovalDeps } from './pending-removals'
import type { PendingResetDeps } from './pending-resets'
import type { PresenceAlertDeps } from './presence-alerts'

// The real Redis presence store, over a Redis whose reads can be made to fail as a timed-out
// command does.
let failing: boolean
let connected: boolean

const presence = JSON.stringify({
  conn: 'c1',
  seenAt: 1,
  status: { agents: {}, agentInstances: true, agentReset: true },
})

useRedis({
  redisEnabled: () => true,
  withRedis: async (op) =>
    failing
      ? null
      : op({
          mget: (keys: string[]) => Promise.resolve(keys.map(() => (connected ? presence : null))),
        } as never),
})

let store: ReturnType<typeof createRedisPresenceStore>

useLocalRuntimePresence({ runtimePresenceStore: () => store })

const scheduled: (() => void)[] = []
const later = (work: () => void) => {
  scheduled.push(work)
}

/** Redis answers again, and whatever was put off runs. */
async function recover() {
  failing = false
  for (const work of scheduled.splice(0)) work()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  failing = true
  connected = true
  store = createRedisPresenceStore()
  scheduled.length = 0
})

const saved = { id: 'r1', actorId: 'owner', teamId: 'team', at: new Date(0) }
const agent = { instanceId: 'agent-1' }

test('a removal saved while presence cannot be read is settled once it can', async () => {
  const removed: unknown[] = []
  const pending: PendingRemoval[] = [{ ...saved, agent }]
  const deps: PendingRemovalDeps = {
    pending: async () => ({ removals: [...pending], owner: 'owner' }),
    remove: async (_to, target) => {
      removed.push(target)
    },
    forgetAgent: async () => {},
    forget: async () => {
      pending.pop()
    },
    isMember: async () => true,
    later,
  }

  await settleIfConnected('owner', 'box', deps)
  expect(scheduled).toHaveLength(1)

  await recover()
  expect(removed).toEqual([agent])
})

test('a reset queued while presence cannot be read is run once it can', async () => {
  const reset: unknown[] = []
  const pending: PendingReset[] = []
  const deps: PendingResetDeps = {
    pending: async () => ({ resets: [...pending], removals: [], owner: 'owner' }),
    presence: (...args) => runtimePresenceStore().get(...args),
    reset: async (_to, target) => {
      reset.push(target)
    },
    record: async (_userId, _deviceId, entry) => {
      pending.push(entry)
    },
    forget: async () => {
      pending.pop()
    },
    retire: async () => {},
    isMember: async () => true,
    later,
  }

  const result = await requestAgentReset(
    { userId: 'owner', deviceId: 'box' },
    agent,
    { actorId: 'owner', teamId: 'team' },
    deps,
  )

  expect(result).toEqual({ state: 'queued', why: 'offline' })
  expect(scheduled).toHaveLength(1)

  await recover()
  expect(reset).toEqual([agent])
  expect(pending).toEqual([])
})

/** The alerts' own presence read, with everything past it recorded. */
function alerts() {
  const sent: string[] = []
  const deps: PresenceAlertDeps = {
    ...presenceAlertDeps,
    getDevice: async () => ({ userId: 'owner', deviceId: 'box', label: 'Box' }) as never,
    memberIds: async () => [],
    markOffline: async () => true,
    notify: (_userIds, change) => {
      sent.push(change.state)
    },
    schedule: later,
  }

  return { deps, sent }
}

async function graceEnds() {
  for (const work of scheduled.splice(0)) work()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

test('a connected computer is not announced offline because its presence cannot be read', async () => {
  const { deps, sent } = alerts()

  await presenceChanged('owner', 'box', false, deps)
  await graceEnds()
  expect(sent).toEqual([])

  await recover()
  expect(sent).toEqual([])
  expect(scheduled).toEqual([])
})

test('a computer still away once presence can be read is announced offline then', async () => {
  const { deps, sent } = alerts()

  connected = false
  await presenceChanged('owner', 'box', false, deps)
  await graceEnds()
  expect(sent).toEqual([])

  await recover()
  expect(sent).toEqual(['offline'])
})
