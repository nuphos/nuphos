import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  boxAgentName,
  diskMeterHint,
  quotaChoices,
  selectorBoxes,
  selectorMetrics,
  sharedBoxOwner,
  signInChoices,
} from './selectorBoxes.ts'

import type { AgentDevice } from '../../../api/device-types'
import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime'

const GB = 1024 ** 3

function agent(
  id: string,
  deviceId?: string,
  extra: Partial<RuntimeInstance> = {},
): RuntimeInstance {
  return {
    id,
    provider: 'claude-code',
    label: id,
    status: 'active',
    kind: deviceId ? 'local' : 'external',
    createdAt: '2026-10-22T00:00:00Z',
    ...(deviceId && {
      local: { ownerUserId: 'u1', deviceId, deviceLabel: `${deviceId} label`, signedIn: true },
    }),
    ...extra,
  } as RuntimeInstance
}

function device(deviceId: string, extra: Partial<AgentDevice> = {}): AgentDevice {
  return {
    deviceId,
    label: `${deviceId} device`,
    platform: 'linux',
    online: true,
    metricsStatus: 'live',
    metrics: {
      sampledAt: '2026-10-22T00:00:00Z',
      cpuPercent: 18,
      memory: { used: 12 * GB, total: 32 * GB },
      disk: { used: 210 * GB, total: 512 * GB },
    },
    ...extra,
  }
}

test('agents group by device id in first-seen order; an agent without a device gets its own group', () => {
  const groups = selectorBoxes(
    [agent('a', 'm5'), agent('cloud-1'), agent('b', 'box'), agent('c', 'm5'), agent('cloud-2')],
    [device('box', { box: { provider: 'instabox', state: 'running' } })],
  )

  assert.deepEqual(
    groups.map((group) => [group.id, group.label, group.agents.map((item) => item.id)]),
    [
      ['device:m5', 'm5 label', ['a', 'c']],
      ['runtime:cloud-1', 'cloud-1', ['cloud-1']],
      ['device:box', 'box device', ['b']],
      ['runtime:cloud-2', 'cloud-2', ['cloud-2']],
    ],
  )
})

test('runtimes group per computer in listed order; an offline computer is one row, last', () => {
  const local = (deviceId: string, signedIn: boolean, online = true) => ({
    ownerUserId: 'u1',
    deviceId,
    deviceLabel: deviceId,
    signedIn,
    online,
  })
  const signedOutQuota: RuntimeQuota = {
    runtimeId: 'cloud-out',
    available: false,
    reason: 'Sign in required',
    windows: [],
  } as RuntimeQuota
  const agents = [
    agent('signed-out', 'box', { local: local('box', false) }),
    agent('refused', 'box', { local: { ...local('box', false), signInRefused: true } }),
    agent('ready', 'box'),
    agent('disabled', 'box', { status: 'disabled' }),
    agent('not-ready', 'box', { notReady: true }),
    agent('away', 'mac', { local: local('mac', true, false) }),
    agent('away-signed-out', 'old', { local: local('old', false, false) }),
    agent('only-signed-out', 'pc', { local: local('pc', false) }),
    agent('only-disabled', 'nas', { status: 'disabled' }),
    agent('cloud-ok'),
    agent('cloud-out'),
  ]
  const groups = selectorBoxes(agents)

  assert.deepEqual(
    groups.map((group) => [group.id, group.unavailable, group.agents.map((item) => item.id)]),
    [
      ['device:box', null, ['refused', 'ready']],
      ['runtime:cloud-ok', null, ['cloud-ok']],
      ['runtime:cloud-out', null, ['cloud-out']],
      ['device:mac', 'Offline', ['away']],
    ],
  )

  // The selected agent stays though signed out, to be signed in again; the others stay hidden.
  const boxAgents = (selectedId: string) =>
    selectorBoxes(agents, [], selectedId)
      .filter((group) => ['device:box', 'device:pc'].includes(group.id))
      .map((group) => group.agents.map((item) => item.id))

  assert.deepEqual(boxAgents('signed-out'), [['signed-out', 'refused', 'ready']])
  assert.deepEqual(boxAgents('only-signed-out'), [['refused', 'ready'], ['only-signed-out']])
  assert.deepEqual(boxAgents('disabled'), [['refused', 'ready']])

  const quotas = new Map([['cloud-out', signedOutQuota]])
  const ids = ({ listed, signIn }: ReturnType<typeof signInChoices>) => [
    listed.map((item) => item.id),
    signIn.map((item) => item.id),
  ]
  const [box, , cloudOut] = groups.map((group) => group.agents)

  // Only runnable agents are listed; the refused ones wait behind one sign-in entry.
  assert.deepEqual(ids(signInChoices(box ?? [])), [['ready'], ['refused']])
  assert.deepEqual(ids(signInChoices(cloudOut ?? [], quotas)), [[], ['cloud-out']])
  // The selected agent stays listed even when refused, so its check shows.
  assert.deepEqual(ids(signInChoices(box ?? [], quotas, 'refused')), [['refused', 'ready'], []])
})

/** A Claude Code runtime's usage: its 5-hour and weekly windows, and an Opus one if given. */
const usage = (
  id: string,
  session: number,
  week: number,
  opus?: number,
): [string, RuntimeQuota] => [
  id,
  {
    runtimeId: id,
    provider: 'claude-code',
    fetchedAt: '2026-10-22T00:00:00Z',
    available: true,
    windows: [
      { id: 'five_hour', label: '5-hour', hours: 5, usedPercent: session, resetsAt: null },
      { id: 'seven_day', label: 'Weekly', hours: 168, usedPercent: week, resetsAt: null },
      ...(opus === undefined
        ? []
        : [
            {
              id: 'seven_day_opus',
              label: 'Weekly · Opus',
              hours: 168,
              scope: 'Opus',
              usedPercent: opus,
              resetsAt: null,
            },
          ]),
    ],
  },
]

test('runtimes run by the share left in the window their row shows; used-up ones go to their own group', () => {
  const quotas = new Map([
    // 18% left in its week; its Opus window, kept for the tooltip, does not count.
    usage('claude', 0, 82, 88),
    usage('codex', 38, 100),
    usage('dsh', 10, 25),
    usage('grok', 45, 20),
    usage('agy', 100, 15),
  ])
  const agents = ['none', 'claude', 'codex', 'dsh', 'grok', 'agy'].map((id) => agent(id, 'box'))
  const ids = ({ listed, outOfQuota }: ReturnType<typeof quotaChoices>) => [
    listed.map((item) => item.id),
    outOfQuota.map((item) => item.id),
  ]

  // Most left first, no usage after the ranked ones, the used-up ones behind one entry.
  assert.deepEqual(ids(quotaChoices(agents, quotas)), [
    ['dsh', 'grok', 'claude', 'none'],
    ['codex', 'agy'],
  ])
  // With nothing left anywhere, the group holds them all in the connection order.
  const spent = new Map(agents.map((item) => usage(item.id, 100, 15)))

  assert.deepEqual(ids(quotaChoices(agents, spent)), [[], agents.map((item) => item.id)])
  // Without usage the connection order holds and nothing is used up.
  assert.deepEqual(ids(quotaChoices(agents)), [agents.map((item) => item.id), []])
})

test('a runtime that meters per model family is out of quota only once every family is', () => {
  const antigravity = (geminiUsed: number, othersUsed: number) =>
    new Map<string, RuntimeQuota>([
      [
        'agy',
        {
          ...usage('agy', 0, 0)[1],
          provider: 'antigravity',
          windows: [
            {
              id: 'gemini-5h',
              label: 'Gemini · 5-hour',
              hours: 5,
              scope: 'Gemini',
              usedPercent: geminiUsed,
              resetsAt: null,
            },
            {
              id: '3p-5h',
              label: 'Claude & GPT · 5-hour',
              hours: 5,
              scope: 'Claude & GPT',
              usedPercent: othersUsed,
              resetsAt: null,
            },
          ],
        },
      ],
    ])
  const out = (quotas: Map<string, RuntimeQuota>) =>
    quotaChoices([agent('agy', 'box')], quotas).outOfQuota.length

  assert.equal(out(antigravity(10, 100)), 0)
  assert.equal(out(antigravity(100, 10)), 0)
  assert.equal(out(antigravity(100, 100)), 1)
})

test('metrics are a live, sane reading or nothing', () => {
  const live = selectorMetrics(device('box'))

  assert.equal(live?.cpu, 18)
  assert.equal(live?.memory, 37.5)
  assert.equal(live?.disk, (210 / 512) * 100)
  assert.equal(live?.capacity, 'Memory 12 / 32 GB · Disk 210 / 512 GB')

  for (const sample of [
    undefined,
    device('box', { metricsStatus: 'unsupported' }),
    device('box', { metricsStatus: 'stale' }),
    device('box', { metrics: null }),
    device('box', {
      metrics: {
        sampledAt: '2026-10-22T00:00:00Z',
        cpuPercent: 140,
        memory: { used: 1, total: 2 },
        disk: { used: 1, total: 2 },
      },
    }),
    device('box', {
      metrics: {
        sampledAt: '2026-10-22T00:00:00Z',
        cpuPercent: 10,
        memory: { used: 40 * GB, total: 32 * GB },
        disk: { used: 1, total: 0 },
      },
    }),
  ]) {
    assert.equal(selectorMetrics(sample), null)
  }
})

test('inside its computer a runtime shows its own name, or its provider', () => {
  const local = { ownerUserId: 'u1', deviceId: 'mac', deviceLabel: 'Studio', signedIn: true }

  assert.equal(
    boxAgentName({
      label: 'Yuanlin (20x) in Studio',
      provider: 'claude-code',
      local: { ...local, agentLabel: 'Yuanlin (20x)' },
    }),
    'Yuanlin (20x)',
  )
  assert.equal(boxAgentName({ label: 'Codex in Studio', provider: 'codex', local }), 'Codex')
  assert.equal(boxAgentName({ label: 'Team Claude', provider: 'claude-code' }), 'Team Claude')
  // Its computer on two accounts: a name a person chose stays, the provider's own name and the
  // number its computer adds to a second agent give way to the account.
  const account = { accountLabel: 'Claude Code · sam@example.com' }

  assert.equal(
    boxAgentName({
      label: 'Reviewer in Studio',
      provider: 'claude-code',
      local: { ...local, ...account, agentLabel: 'Reviewer' },
    }),
    'Reviewer',
  )
  assert.equal(
    boxAgentName({
      label: 'Claude Code 2 in Studio',
      provider: 'claude-code',
      local: { ...local, ...account, agentLabel: 'Claude Code 2' },
    }),
    'Claude Code · sam@example.com',
  )
})

test('shared-host disclosure follows grants, without warning owners', async () => {
  const { showSharedComputerDisclosure } = await import('./selectorBoxes.ts')
  const agents = [{ local: { shared: { level: 'full' } } }] as unknown as Parameters<
    typeof selectorBoxes
  >[0]

  for (const access of ['owner', 'manage', 'use'] as const) {
    assert.equal(
      showSharedComputerDisclosure({ device: device('fixture', { access }), agents }),
      access !== 'owner',
    )
  }
  assert.equal(showSharedComputerDisclosure({ agents }), true)
  assert.equal(showSharedComputerDisclosure({ agents: [] }), false)
})

test("a teammate's computer names its owner; the viewer's own, a cloud one and the cloud do not", () => {
  const members = [
    {
      id: 'alice',
      name: 'Alice',
      email: 'hello@hermai.ai',
      username: 'alice',
      role: 'EDITOR' as const,
      joinedAt: '2026-01-01T00:00:00Z',
    },
  ]
  const shared = device('mini', { access: 'use', ownerUserId: 'alice' })

  assert.equal(sharedBoxOwner({ device: shared }, members), 'Shared by hello@hermai.ai')
  assert.equal(sharedBoxOwner({ device: shared }, null), 'Shared by a teammate')
  assert.equal(
    sharedBoxOwner({ device: device('mbp', { access: 'owner', ownerUserId: 'u1' }) }, members),
    null,
  )
  assert.equal(
    sharedBoxOwner(
      {
        device: device('box', {
          access: 'use',
          ownerUserId: 'alice',
          box: { provider: 'instabox' } as AgentDevice['box'],
        }),
      },
      members,
    ),
    null,
  )
  assert.equal(sharedBoxOwner({}, members), null)
})

test('the disk meter tells anyone a computer is shared with that it is almost full', () => {
  const shared = (access: AgentDevice['access']) => ({
    label: 'Studio Mac',
    device: device('m5', {
      access,
      ownerUserId: 'u1',
      metrics: {
        sampledAt: '2026-11-18T00:00:00Z',
        cpuPercent: 10,
        memory: { used: 8 * GB, total: 32 * GB },
        disk: { used: 480 * GB, total: 500 * GB },
      },
    }),
  })

  // #7535: whoever it is shared with may free space, whichever word the backend uses.
  assert.equal(diskMeterHint(shared('use')), 'Studio Mac’s disk is almost full (96%).')
  assert.equal(diskMeterHint(shared('manage')), 'Studio Mac’s disk is almost full (96%).')
  assert.equal(diskMeterHint({ label: 'm5', device: device('m5') }), null)
})

test('a connected computer whose agents are absent is not grouped as offline', () => {
  const absent = agent('a', 'mac')

  absent.local = { ...absent.local!, online: false, probeError: 'The agent stopped.' }
  assert.equal(selectorBoxes([absent], [])[0]?.unavailable, null)
})
