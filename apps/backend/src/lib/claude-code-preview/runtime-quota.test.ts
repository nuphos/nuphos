import { expect, test } from 'bun:test'

import {
  fetchRuntimeQuota,
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizePiUsage,
} from './runtime-quota'
import { normalizeAntigravityUsage } from './runtime-quota-antigravity'
import { normalizeCodebuddyUsage, normalizeCursorUsage } from './runtime-quota-local'
import { normalizeGrokUsage } from './runtime-quota-grok'
import { normalizeHermesUsage, normalizeOpenCodeGoUsage } from './runtime-quota-windows'

import type { RuntimeInstance } from './runtime-instances'

const fetchedAt = '2026-09-15T12:00:00.000Z'
const claude: RuntimeInstance = {
  id: 'claude-1',
  provider: 'claude-code',
  label: 'Claude',
  status: 'active',
  kind: 'development',
  createdAt: fetchedAt,
}
const codex: RuntimeInstance = { ...claude, id: 'codex-1', provider: 'codex', label: 'Codex' }

test('normalizes Claude usage windows', () => {
  const quota = normalizeClaudeUsage(
    claude,
    {
      five_hour: { utilization: 38.26, resets_at: '2026-09-15T14:30:00Z' },
      seven_day: { utilization: 12, resets_at: null },
      seven_day_opus: null,
      extra_usage: { enabled: false },
    },
    fetchedAt,
  )

  expect(quota.available).toBe(true)
  expect(quota.windows).toEqual([
    {
      id: 'five_hour',
      label: '5-hour',
      hours: 5,
      usedPercent: 38.3,
      resetsAt: '2026-09-15T14:30:00Z',
    },
    { id: 'seven_day', label: 'Weekly', hours: 168, usedPercent: 12, resetsAt: null },
  ])
})

test('normalizes Codex usage windows with relative resets', () => {
  const quota = normalizeCodexUsage(
    codex,
    {
      plan_type: 'plus',
      rate_limit: {
        allowed: true,
        primary_window: {
          used_percent: 61,
          limit_window_seconds: 18_000,
          reset_after_seconds: 600,
        },
        secondary_window: { used_percent: 130, limit_window_seconds: 604_800 },
      },
    },
    fetchedAt,
  )

  expect(quota.plan).toBe('plus')
  expect(quota.windows).toEqual([
    {
      id: 'primary',
      label: '5-hour',
      hours: 5,
      usedPercent: 61,
      resetsAt: '2026-09-15T12:10:00.000Z',
    },
    { id: 'secondary', label: 'Weekly', hours: 168, usedPercent: 100, resetsAt: null },
  ])
})

test('an out-of-range Codex reset reads as no reset time', () => {
  const quota = normalizeCodexUsage(
    codex,
    {
      rate_limit: {
        primary_window: {
          used_percent: 10,
          limit_window_seconds: 18_000,
          reset_after_seconds: 1e15,
        },
      },
    },
    fetchedAt,
  )

  expect(quota.windows).toEqual([
    { id: 'primary', label: '5-hour', hours: 5, usedPercent: 10, resetsAt: null },
  ])
})

test('unrecognized bodies are unavailable rather than thrown', () => {
  expect(normalizeClaudeUsage(claude, 'nope', fetchedAt).available).toBe(false)
  expect(normalizeCodexUsage(codex, { rate_limit: null }, fetchedAt)).toMatchObject({
    available: false,
    reason: 'No usage windows reported',
  })
})

const grok: RuntimeInstance = { ...claude, id: 'grok-1', provider: 'grok', label: 'Grok' }

test("normalizes Grok's billing period", () => {
  expect(
    normalizeGrokUsage(
      grok,
      {
        config: {
          creditUsagePercent: 12.34,
          currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2026-10-06T06:37:43Z' },
        },
        subscription_tier: 'SuperGrok',
      },
      fetchedAt,
    ),
  ).toMatchObject({
    available: true,
    windows: [
      {
        id: 'period',
        label: 'Weekly',
        hours: 168,
        usedPercent: 12.3,
        resetsAt: '2026-10-06T06:37:43Z',
      },
    ],
  })
})

test('reads a Grok period with no credit use yet as 0%', () => {
  // What a fresh SuperGrok account answers: protobuf JSON leaves a zero out.
  const body = {
    config: {
      currentPeriod: {
        type: 'USAGE_PERIOD_TYPE_WEEKLY',
        start: '2026-11-17T06:37:43.943694+00:00',
        end: '2026-11-24T06:37:43.943694+00:00',
      },
      onDemandCap: { val: 0 },
      onDemandUsed: { val: 0 },
      prepaidBalance: { val: 0 },
      isUnifiedBillingUser: true,
    },
    subscription_tier: 'SuperGrok Plus',
  }

  expect(normalizeGrokUsage(grok, body, fetchedAt)).toMatchObject({
    available: true,
    windows: [
      {
        id: 'period',
        label: 'Weekly',
        hours: 168,
        usedPercent: 0,
        resetsAt: '2026-11-24T06:37:43.943694+00:00',
      },
    ],
  })
})

test("normalizes Antigravity's usage buckets", async () => {
  const body = {
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          {
            buckets: [
              { id: 'gemini-5h', remaining_fraction: 0.867, reset_time: '2026-09-25T14:51:03Z' },
              {
                id: 'gemini-weekly',
                remaining_fraction: 0.853,
                reset_time: '2026-09-30T06:16:21Z',
              },
            ],
          },
          { buckets: [{ id: '3p-5h', reset_time: '2026-09-25T15:00:00Z' }] },
          { buckets: [{ id: 'future-group', remaining_fraction: 0.5 }] },
        ],
      },
    },
  }

  expect(normalizeAntigravityUsage(claude, body, '2026-09-25T14:00:00Z')).toMatchObject({
    available: true,
    windows: [
      {
        id: 'gemini-5h',
        label: 'Gemini · 5-hour',
        hours: 5,
        scope: 'Gemini',
        usedPercent: 13.3,
        resetsAt: '2026-09-25T14:51:03Z',
      },
      {
        id: 'gemini-weekly',
        label: 'Gemini · Weekly',
        hours: 168,
        scope: 'Gemini',
        usedPercent: 14.7,
      },
      { id: '3p-5h', usedPercent: 100, resetsAt: '2026-09-25T15:00:00Z' },
    ],
  })
  expect(
    normalizeAntigravityUsage(claude, { status: 'ERROR' }, '2026-09-25T14:00:00Z'),
  ).toMatchObject({
    available: false,
  })
})

const onOwnComputer = (
  usage?: unknown,
  signedIn: boolean | null = true,
  usageAt?: string,
): RuntimeInstance => ({
  ...claude,
  id: 'local-1',
  kind: 'local',
  local: {
    ownerUserId: 'u1',
    deviceId: 'd1',
    deviceLabel: 'My Mac',
    online: true,
    signedIn,
    ...(usage !== undefined ? { usage } : {}),
    ...(usageAt ? { usageAt } : {}),
  },
})

test('an agent without a usage API reports none', async () => {
  const opencode: RuntimeInstance = {
    ...claude,
    id: 'oc-1',
    provider: 'opencode',
    label: 'OpenCode',
  }

  expect(await fetchRuntimeQuota(opencode, {})).toMatchObject({
    available: false,
    reason: 'OpenCode does not report usage',
  })
})

test('a runtime that is not on a computer has no usage to read', async () => {
  expect(await fetchRuntimeQuota(claude, {})).toMatchObject({
    available: false,
    reason: 'Usage is read from a computer',
  })
})

test('an agent on your own computer reports what it already read', async () => {
  const quota = await fetchRuntimeQuota(
    onOwnComputer({ seven_day: { utilization: 42, resets_at: '2026-09-18T09:00:00Z' } }),
    {},
  )

  expect(quota.windows).toEqual([
    {
      id: 'seven_day',
      label: 'Weekly',
      hours: 168,
      usedPercent: 42,
      resetsAt: '2026-09-18T09:00:00Z',
    },
  ])
})

test('a Codex window is anchored to when that computer asked, not to this request', async () => {
  const readAt = '2026-09-15T12:00:00.000Z'
  const quota = await fetchRuntimeQuota(
    {
      ...onOwnComputer(
        { rate_limit: { primary_window: { used_percent: 20, reset_after_seconds: 600 } } },
        true,
        readAt,
      ),
      provider: 'codex',
    },
    {},
  )

  // Ten minutes after the computer asked — not ten minutes from now, which is
  // what a snapshot re-stamped on every poll would keep promising.
  expect(quota.windows[0]?.resetsAt).toBe('2026-09-15T12:10:00.000Z')
  expect(quota.fetchedAt).toBe(readAt)
})

test('a computer that reported no usage says why', async () => {
  expect((await fetchRuntimeQuota(onOwnComputer(undefined, false), {})).reason).toBe(
    'Sign in to Claude Code from the Runtimes page',
  )
  expect((await fetchRuntimeQuota(onOwnComputer(), {})).reason).toBe(
    'That computer has not reported usage yet',
  )
})

test('an agent on your own computer keeps its readings in the history like any other', async () => {
  const recorded: string[] = []
  const record = (quota: { runtimeId: string; fetchedAt: string }) => {
    recorded.push(`${quota.runtimeId}@${quota.fetchedAt}`)

    return Promise.resolve()
  }
  const usage = { five_hour: { utilization: 5, resets_at: null } }

  await fetchRuntimeQuota(onOwnComputer(usage, true, '2026-09-15T12:00:00.000Z'), {
    record,
  })
  // No instant to key it by, so nothing is kept rather than a row per poll.
  await fetchRuntimeQuota(onOwnComputer(usage), { record })
  expect(recorded).toEqual(['local-1@2026-09-15T12:00:00.000Z'])
})

test("normalizes Cursor's billing cycle and CodeBuddy's credits", () => {
  const cursor = {
    ...claude,
    id: 'cursor-1',
    provider: 'cursor',
    label: 'Cursor',
  } as RuntimeInstance
  const codebuddy = {
    ...cursor,
    id: 'cb-1',
    provider: 'codebuddy',
    label: 'CodeBuddy',
  } as RuntimeInstance

  expect(
    normalizeCursorUsage(
      cursor,
      { billingCycleEnd: '1798761600000', planUsage: { totalPercentUsed: 41.54 } },
      fetchedAt,
    ),
  ).toMatchObject({
    available: true,
    windows: [{ id: 'period', usedPercent: 41.5, resetsAt: '2027-01-01T00:00:00.000Z' }],
  })
  // Nothing used yet: the field is left out, not zero.
  expect(normalizeCursorUsage(cursor, { planUsage: {} }, fetchedAt).windows[0]?.usedPercent).toBe(0)
  expect(normalizeCursorUsage(cursor, {}, fetchedAt).available).toBe(false)

  expect(
    normalizeCodebuddyUsage(
      codebuddy,
      {
        code: 0,
        data: {
          SubscriptionPackageName: 'Free',
          Packages: [
            { CycleTotalCapacity: '100', CycleRemainCapacity: '60.5', CapacityUnit: 'credits' },
            { CycleTotalCapacity: '100', CycleRemainCapacity: '100', CapacityUnit: 'credits' },
          ],
        },
      },
      fetchedAt,
    ),
  ).toMatchObject({
    available: true,
    plan: 'Free',
    windows: [{ id: 'period', usedPercent: 19.8, resetsAt: null }],
  })
  expect(normalizeCodebuddyUsage(codebuddy, { data: { Packages: [] } }, fetchedAt).available).toBe(
    false,
  )
})

test('Cursor and CodeBuddy are read on the computer only, never probed in the cloud', async () => {
  const hosted = {
    ...claude,
    id: 'cursor-2',
    provider: 'cursor',
    label: 'Cursor',
  } as RuntimeInstance

  expect(await fetchRuntimeQuota(hosted, {})).toMatchObject({
    available: false,
    reason: 'Cursor does not report usage',
  })
})

const packages = (remain: unknown) => ({
  data: { Packages: [{ CycleTotalCapacity: '100', CycleRemainCapacity: remain }] },
})

test('a reading that cannot be trusted is unavailable, never a made-up zero', () => {
  const cursor = {
    ...claude,
    id: 'cursor-3',
    provider: 'cursor',
    label: 'Cursor',
  } as RuntimeInstance
  const codebuddy = {
    ...cursor,
    id: 'cb-3',
    provider: 'codebuddy',
    label: 'CodeBuddy',
  } as RuntimeInstance

  for (const remain of [undefined, null, '--', '', '-5'])
    expect(normalizeCodebuddyUsage(codebuddy, packages(remain), fetchedAt).available).toBe(false)
  // Rollover: more left than granted reads as nothing used.
  expect(
    normalizeCodebuddyUsage(codebuddy, packages('150'), fetchedAt).windows[0]?.usedPercent,
  ).toBe(0)

  // A cycle end Date cannot hold is no reset, and does not throw.
  expect(
    normalizeCursorUsage(
      cursor,
      { billingCycleEnd: '99999999999999999', planUsage: { totalPercentUsed: 10 } },
      fetchedAt,
    ).windows[0]?.resetsAt,
  ).toBeNull()
})

test('normalizes the windows Hermes reports, one series per provider and label', () => {
  const hermes: RuntimeInstance = { ...claude, id: 'h-1', provider: 'hermes', label: 'Hermes' }

  expect(
    normalizeHermesUsage(
      hermes,
      {
        provider: 'openai-codex',
        plan: 'Plus',
        windows: [
          { label: 'Session', used_percent: 37, resets_at: '2026-09-15T14:30:00+00:00' },
          { label: 'Weekly', used_percent: 120, resets_at: null },
        ],
      },
      fetchedAt,
    ),
  ).toMatchObject({
    available: true,
    plan: 'Plus',
    windows: [
      { id: 'openai-codex-session', hours: 5, usedPercent: 37 },
      { id: 'openai-codex-weekly', hours: 168, usedPercent: 100, resetsAt: null },
    ],
  })
  expect(
    normalizeHermesUsage(
      hermes,
      {
        windows: [
          { label: 'Weekly', used_percent: null },
          { label: 'Daily', used_percent: 5 },
        ],
      },
      fetchedAt,
    ).windows,
  ).toMatchObject([{ id: 'daily', usedPercent: 5 }])
  const labels = ['Current session', 'Current week', 'Opus week', 'Sonnet week', 'API key quota']
  const anthropic = normalizeHermesUsage(
    hermes,
    { provider: 'anthropic', windows: labels.map((label) => ({ label, used_percent: 1 })) },
    fetchedAt,
  )

  expect(anthropic.windows.map(({ hours, scope }) => [hours, scope])).toEqual([
    [5, undefined],
    [168, undefined],
    [168, 'Opus'],
    [168, 'Sonnet'],
    [undefined, undefined],
  ])
  expect(normalizeHermesUsage(hermes, { windows: [] }, fetchedAt).available).toBe(false)
  expect(normalizeHermesUsage(hermes, 'nope', fetchedAt).available).toBe(false)
})

test('normalizes the OpenCode Go windows DeepSeek Harness reports', () => {
  const dsh: RuntimeInstance = { ...claude, id: 'd-1', provider: 'dsh', label: 'DSH' }

  expect(
    normalizeOpenCodeGoUsage(
      dsh,
      {
        usage: {
          rolling: { status: 'ok', percent: 3, resetsAt: '2026-09-16T21:44:55.176Z' },
          monthly: { status: 'ok', percent: 2, resetsAt: '2026-10-13T02:13:38.176Z' },
        },
      },
      fetchedAt,
    ).windows,
  ).toMatchObject([
    { id: 'rolling', label: 'Rolling window', usedPercent: 3 },
    { id: 'monthly', label: 'Monthly', hours: 720, usedPercent: 2 },
  ])
  expect(normalizeOpenCodeGoUsage(dsh, { type: 'error' }, fetchedAt).available).toBe(false)
})

test('Pi reports the usage of the subscription it is signed in to', () => {
  const pi: RuntimeInstance = { ...claude, id: 'pi-1', provider: 'pi', label: 'Pi' }

  expect(
    normalizePiUsage(
      pi,
      { via: 'anthropic', usage: { seven_day: { utilization: 12, resets_at: null } } },
      fetchedAt,
    ).windows,
  ).toMatchObject([{ id: 'seven_day', usedPercent: 12 }])
  expect(
    normalizePiUsage(
      pi,
      { via: 'openai-codex', usage: { rate_limit: { primary_window: { used_percent: 5 } } } },
      fetchedAt,
    ).windows,
  ).toMatchObject([{ id: 'primary', usedPercent: 5 }])
  expect(normalizePiUsage(pi, { via: 'xai', usage: {} }, fetchedAt).available).toBe(false)
})
