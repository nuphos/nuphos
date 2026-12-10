import { beforeEach, describe, expect, test } from 'bun:test'

import {
  OFFLINE_GRACE_MS,
  agentSignedOut,
  alertRecipients,
  presenceChanged,
} from './presence-alerts'

import type { PresenceAlertDeps } from './presence-alerts'
import type { AgentDevice } from './store'
import type { ComputerChange } from '@/lib/push/computer-alerts'

const mac: AgentDevice = {
  userId: 'owner',
  deviceId: 'mac-1',
  label: 'MacBook Pro',
  platform: 'darwin',
  allowLocalExec: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

let online: boolean
let marked: Set<string>
let scheduled: { work: () => void; delayMs: number }[]
let sent: { userIds: string[]; state: ComputerChange['state']; title: string; body: string }[]

const deps: PresenceAlertDeps = {
  online: async () => online,
  getDevice: async () => mac,
  memberIds: async () => ['owner', 'ana', 'ben'],
  markOffline: async (_userId, deviceId) => !marked.has(deviceId) && Boolean(marked.add(deviceId)),
  clearOffline: async (_userId, deviceId) => marked.delete(deviceId),
  notify: (userIds, change) => {
    sent.push({ userIds, state: change.state, title: change.title, body: change.body })
  },
  schedule: (work, delayMs) => {
    scheduled.push({ work, delayMs })
  },
}

async function runScheduled() {
  for (const { work } of scheduled.splice(0)) work()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  online = false
  marked = new Set()
  scheduled = []
  sent = []
})

describe('presence alerts', () => {
  test('offline is announced once, after the grace period', async () => {
    await presenceChanged('owner', 'mac-1', false, deps)
    expect(scheduled[0]?.delayMs).toBe(OFFLINE_GRACE_MS)
    expect(sent).toEqual([])
    await runScheduled()
    await presenceChanged('owner', 'mac-1', false, deps)
    await runScheduled()

    expect(sent).toEqual([
      {
        userIds: ['owner'],
        state: 'offline',
        title: 'MacBook Pro is offline',
        body: "Agents can't run on it until it reconnects to Nuphos.",
      },
    ])
  })

  test('a computer back inside the grace period sends nothing', async () => {
    await presenceChanged('owner', 'mac-1', false, deps)
    online = true
    await presenceChanged('owner', 'mac-1', true, deps)
    await runScheduled()

    expect(sent).toEqual([])
  })

  test('back online only follows an offline alert', async () => {
    await presenceChanged('owner', 'mac-1', true, deps)
    expect(sent).toEqual([])
    await presenceChanged('owner', 'mac-1', false, deps)
    await runScheduled()
    await presenceChanged('owner', 'mac-1', true, deps)

    expect(sent.map((alert) => alert.title)).toEqual([
      'MacBook Pro is offline',
      'MacBook Pro is back online',
    ])
  })
})

// #4489: a lost sign-in reaches the people who can end it, before a turn fails.
describe('agent sign-out alerts', () => {
  const claude = { runtimeId: 'local_owner_mac-1', label: 'Claude Code', conversations: 3 }

  test('only the owner, who can sign it in again, hears it, with what is waiting', async () => {
    // Shared with the team: a teammate cannot sign an agent in on someone else's computer.
    const shared = {
      ...deps,
      getDevice: async () => ({ ...mac, access: [{ teamId: 't', everyone: true }] }) as AgentDevice,
    }

    await agentSignedOut('owner', 'mac-1', claude, shared)

    expect(sent).toEqual([
      {
        userIds: ['owner'],
        state: 'signed_out:local_owner_mac-1',
        title: 'Claude Code is signed out on MacBook Pro',
        body: "3 conversations on it can't run until you sign it in again from the Runtimes page.",
      },
    ])
  })

  test('an unknown count still says what to do', async () => {
    await agentSignedOut('owner', 'mac-1', { ...claude, conversations: null }, deps)

    expect(sent[0]?.body).toBe(
      "Conversations on it can't run until you sign it in again from the Runtimes page.",
    )
  })

  test('a computer that is gone alerts nobody', async () => {
    await agentSignedOut('owner', 'mac-1', claude, { ...deps, getDevice: async () => null })

    expect(sent).toEqual([])
  })
})

describe('alert recipients', () => {
  const members = async (teamId: string) =>
    teamId === 'team-1' ? ['owner', 'ana', 'ben', 'cy'] : ['ana']

  test('the owner and the members it is shared with', async () => {
    const shared: AgentDevice = {
      ...mac,
      access: [
        { teamId: 'team-1', everyone: false, userIds: ['ana', 'gone'], managerIds: ['ben'] },
      ],
    }

    expect(await alertRecipients(shared, members)).toEqual(['owner', 'ana', 'ben'])
  })

  test('shared with everyone reaches the whole team', async () => {
    const shared: AgentDevice = {
      ...mac,
      access: [{ teamId: 'team-1', everyone: true, userIds: [], managerIds: [] }],
    }

    expect(await alertRecipients(shared, members)).toEqual(['owner', 'ana', 'ben', 'cy'])
  })

  test('a team the owner left shares nothing', async () => {
    const shared: AgentDevice = {
      ...mac,
      access: [{ teamId: 'team-2', everyone: true, userIds: [], managerIds: [] }],
    }

    expect(await alertRecipients(shared, members)).toEqual(['owner'])
  })
})
