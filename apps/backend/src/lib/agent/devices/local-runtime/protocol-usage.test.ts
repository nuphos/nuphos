import { expect, test } from 'bun:test'

import { normalizeAntigravityUsage } from '@/lib/claude-code-preview/runtime-quota-antigravity'

import { localRuntimeStatusSchema } from './protocol'

import type { RuntimeInstance } from '@/lib/claude-code-preview/runtime-instances'

const usage = {
  five_hour: { utilization: 38.2, resets_at: '2026-09-15T14:30:00Z' },
  seven_day: { utilization: 12, resets_at: null },
}

test('a computer reports usage the quota normalizer can read', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: { 'claude-code': { cli: { installed: true, loggedIn: true }, usage } },
  })

  expect(parsed.agents['claude-code']?.usage).toEqual(usage)
})

test('a Codex reading keeps whether credits still pay, never the balance', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: {
      codex: {
        cli: { installed: true, loggedIn: true },
        usage: {
          plan_type: 'pro',
          credits: {
            has_credits: true,
            unlimited: false,
            overage_limit_reached: false,
            balance: '43256.31',
          },
        },
      },
    },
  })

  expect(parsed.agents.codex?.usage).toEqual({
    plan_type: 'pro',
    credits: { has_credits: true, unlimited: false, overage_limit_reached: false },
  })
})

test('anything else in the usage field is stripped before the team can see it', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: {
      'claude-code': {
        cli: { installed: true, loggedIn: true },
        usage: {
          seven_day: { utilization: 1, resets_at: null, note: 'x'.repeat(5_000) },
          smuggled: 'y'.repeat(2_000_000),
          nested: { deep: { deeper: [1, 2, 3] } },
        },
      },
    },
  })

  expect(parsed.agents['claude-code']?.usage).toEqual({
    seven_day: { utilization: 1, resets_at: null },
  })
})

test('a window the provider adds later does not cost the whole status frame', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: {
      codex: {
        cli: { installed: true, loggedIn: true },
        usage: { plan_type: 'plus', thirty_day: { used_percent: 4 } },
      },
    },
  })

  expect(parsed.agents.codex?.usage).toEqual({ plan_type: 'plus' })
})

test('a reading that does not fit costs the reading, never the heartbeat', () => {
  const parsed = localRuntimeStatusSchema.parse({
    localExec: true,
    agents: {
      'claude-code': {
        cli: { installed: true, loggedIn: true },
        usage: { five_hour: { utilization: '38%' }, seven_day: { utilization: 12 } },
      },
      codex: { cli: { installed: true, loggedIn: null }, usage: 'not an object at all' },
    },
  })

  // The malformed window is dropped, the sound one beside it survives, and both
  // agents are still in the heartbeat.
  expect(parsed.agents['claude-code']?.usage).toEqual({
    five_hour: null,
    seven_day: { utilization: 12 },
  })
  expect(parsed.agents.codex?.usage).toBeUndefined()
  expect(parsed.agents.codex?.cli.installed).toBe(true)
  expect(parsed.localExec).toBe(true)
})

test('a computer on an older Desktop still reports its fast switch', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: {
      codex: {
        cli: { installed: true, loggedIn: true },
        models: {
          models: [{ id: 'astra', name: 'Astra' }],
          defaultModel: 'astra',
          controls: { astra: { effort: [], fast: true, defaultFast: 'off' } },
        },
      },
    },
  })

  expect(parsed.agents.codex?.models?.controls.astra?.fast.map((choice) => choice.value)).toEqual([
    'on',
    'off',
  ])
})

test('Antigravity presence survives tunnel validation with its sign-in status', () => {
  const agent = { cli: { installed: true, loggedIn: true }, version: '1.5.4' }

  expect(
    localRuntimeStatusSchema.parse({ agents: { antigravity: agent } }).agents.antigravity,
  ).toEqual(agent)
})

test("Antigravity's usage buckets survive the presence schema and become windows", () => {
  const antigravity: RuntimeInstance = {
    id: 'antigravity-1',
    provider: 'antigravity',
    label: 'Antigravity',
    status: 'active',
    kind: 'local',
    createdAt: '2026-09-25T12:00:00Z',
  }
  const reading = {
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          {
            buckets: [
              { id: 'gemini-5h', remaining_fraction: 0.867, reset_time: '2026-09-25T14:51:03Z' },
              { id: '3p-weekly', remaining_fraction: 0.5, reset_time: null },
            ],
          },
        ],
      },
    },
  }
  const parsed = localRuntimeStatusSchema.parse({
    agents: { antigravity: { cli: { installed: true, loggedIn: true }, usage: reading } },
  })

  expect(parsed.agents.antigravity?.usage).toEqual(reading)
  expect(
    normalizeAntigravityUsage(
      antigravity,
      parsed.agents.antigravity?.usage,
      '2026-09-25T14:00:00Z',
    ),
  ).toMatchObject({
    available: true,
    windows: [
      { id: 'gemini-5h', usedPercent: 13.3, resetsAt: '2026-09-25T14:51:03Z' },
      { id: '3p-weekly', usedPercent: 50, resetsAt: null },
    ],
  })
})

test('a computer names its account only by a 20-hex key, never anything else', () => {
  const parse = (accountKey: unknown) =>
    localRuntimeStatusSchema.parse({
      agents: { 'claude-code': { cli: { installed: true, loggedIn: true }, accountKey } },
    }).agents['claude-code']?.accountKey

  expect(parse('0123456789abcdef0123')).toBe('0123456789abcdef0123')
  // An email, a raw id, an older Desktop's person-only key or a longer hash costs
  // the key, never the heartbeat.
  for (const bad of [
    'someone@example.com',
    'acc-1',
    '0123456789abcdef',
    '0123456789abcdef01234',
    42,
  ])
    expect(parse(bad)).toBeUndefined()
})

test('Grok, Cursor and CodeBuddy readings keep the fields their normalizers read', () => {
  const readings = {
    grok: {
      config: {
        creditUsagePercent: 12,
        currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2026-10-06T06:37:43Z' },
      },
    },
    cursor: { billingCycleEnd: '1798761600000', planUsage: { totalPercentUsed: 41.5 } },
    codebuddy: {
      data: {
        SubscriptionPackageName: 'Free',
        Packages: [
          { CycleTotalCapacity: '100', CycleRemainCapacity: '60', CapacityUnit: 'credits' },
        ],
      },
    },
  }
  const parsed = localRuntimeStatusSchema.parse({
    agents: Object.fromEntries(
      Object.entries(readings).map(([name, reading]) => [
        name,
        { cli: { installed: true, loggedIn: true }, usage: reading },
      ]),
    ),
  })

  for (const [name, reading] of Object.entries(readings))
    expect(parsed.agents[name as keyof typeof parsed.agents]?.usage).toEqual(reading)
})

test('a foreign shape under one provider key keeps the other fields of the reading', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: {
      cursor: {
        cli: { installed: true, loggedIn: true },
        usage: {
          billingCycleEnd: '1798761600000',
          planUsage: { totalPercentUsed: 41.5 },
          data: 'not an object',
          config: 7,
        },
      },
    },
  })

  expect(parsed.agents.cursor?.usage).toEqual({
    billingCycleEnd: '1798761600000',
    planUsage: { totalPercentUsed: 41.5 },
  })
})

test.each([
  [
    'hermes',
    {
      provider: 'codex',
      plan: 'plus',
      windows: [{ label: 'Weekly', used_percent: 37, resets_at: null }],
    },
  ],
  ['dsh', { usage: { weekly: { percent: 37, resetsAt: '2026-12-08T00:00:00Z' } } }],
  ['pi', { via: 'anthropic', usage: { seven_day: { utilization: 37, resets_at: null } } }],
])('%s usage survives the presence schema', (agent, usage) => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: { [agent]: { cli: { installed: true, loggedIn: true }, usage } },
  })

  expect(Object.values(parsed.agents)[0]?.usage).toEqual(usage)
})

test('a computer’s custom agent keeps its status, which the schema would otherwise strip', () => {
  const parsed = localRuntimeStatusSchema.parse({
    agents: { custom: { cli: { installed: true, loggedIn: true } } },
  })

  expect(parsed.agents.custom?.cli).toEqual({ installed: true, loggedIn: true })
})
