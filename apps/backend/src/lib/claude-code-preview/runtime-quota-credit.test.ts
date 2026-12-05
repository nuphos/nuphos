import { beforeEach, expect, spyOn, test } from 'bun:test'

import { clearBoxCreditCache, FREE_CREDIT_WINDOW, withBoxCredit } from './runtime-quota-credit'
import { unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { BoxCreditDeps } from './runtime-quota-credit'

const box = (id: string, extra: Partial<RuntimeInstance['local']> = {}): RuntimeInstance => ({
  id,
  provider: 'opencode',
  label: 'OpenCode in Pied Piper Box',
  status: 'active',
  kind: 'local',
  createdAt: '2026-11-01T00:00:00Z',
  local: {
    ownerUserId: 'richard',
    deviceId: 'd1',
    deviceLabel: 'Pied Piper Box',
    online: true,
    box: { provider: 'instabox' },
    ...extra,
  } as RuntimeInstance['local'],
})
const FETCHED = '2026-12-01T00:00:00.000Z'
const noUsage = (instance: RuntimeInstance) => unavailable(instance, FETCHED, 'does not report')

function deps(read: BoxCreditDeps['read'], now = { at: Date.parse(FETCHED) }) {
  const reads: string[] = []

  return {
    reads,
    now,
    deps: {
      keyHash: (instance: RuntimeInstance) =>
        Promise.resolve(instance.id === 'nokey' ? undefined : `hash-${instance.id}`),
      read: (hash: string) => {
        reads.push(hash)

        return read(hash)
      },
      now: () => now.at,
    } satisfies BoxCreditDeps,
  }
}

const quiet = () => null
const eventOf = (line: unknown) => (JSON.parse(String(line)) as { event: string }).event

beforeEach(() => clearBoxCreditCache())

test('a Box’s OpenCode reports its free credit as a window in dollars that never resets', async () => {
  const instance = box('r1')
  const { deps: d } = deps(() => Promise.resolve({ usage: 0.82, limit: 1, remaining: 0.18 }))

  expect(await withBoxCredit([noUsage(instance)], [instance], d)).toEqual([
    {
      runtimeId: 'r1',
      provider: 'opencode',
      fetchedAt: FETCHED,
      available: true,
      windows: [
        {
          id: FREE_CREDIT_WINDOW,
          label: 'Free credit',
          usedPercent: 82,
          resetsAt: null,
          remainingUsd: 0.18,
          limitUsd: 1,
        },
      ],
    },
  ])
})

test('other agents, added OpenCodes, keyless Boxes and unreadable keys keep their reading', async () => {
  const claude = { ...box('c1'), provider: 'claude-code' as const }
  const own = box('o1', { box: undefined })
  const added = box('a1', { instanceId: 'i1' })
  const keyless = box('nokey')
  const failing = box('f1')
  const all = [claude, own, added, keyless, failing]
  const quotas = all.map(noUsage)
  const { deps: d, reads } = deps(() => Promise.reject(new Error('OpenRouter is down')))

  expect(await withBoxCredit(quotas, all, d)).toEqual(quotas)
  expect(reads).toEqual(['hash-f1'])
})

test('a usage read that times out is logged at warn, any other failure at error', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(quiet)
  const error = spyOn(console, 'error').mockImplementation(quiet)
  const timedOut = box('t1')
  const refused = box('f1')

  try {
    await withBoxCredit(
      [noUsage(timedOut)],
      [timedOut],
      deps(() => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))).deps,
    )
    await withBoxCredit(
      [noUsage(refused)],
      [refused],
      deps(() => Promise.reject(new Error('OpenRouter refused the key lookup with 500'))).deps,
    )
    expect(warn.mock.calls.map(([line]) => eventOf(line))).toEqual([
      'agent.box.openrouter_usage_failed',
    ])
    expect(error.mock.calls.map(([line]) => eventOf(line))).toEqual([
      'agent.box.openrouter_usage_failed',
    ])
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})

test('a key is asked about at most once a minute', async () => {
  const instance = box('r1')
  const {
    deps: d,
    reads,
    now,
  } = deps(() => Promise.resolve({ usage: 0.5, limit: 1, remaining: 0.5 }))

  await withBoxCredit([noUsage(instance)], [instance], d)
  now.at += 59_000
  await withBoxCredit([noUsage(instance)], [instance], d)
  expect(reads).toEqual(['hash-r1'])
  now.at += 1_000
  await withBoxCredit([noUsage(instance)], [instance], d)
  expect(reads).toEqual(['hash-r1', 'hash-r1'])
})

test('spending past the limit reads as all used', async () => {
  const instance = box('r1')
  const { deps: d } = deps(() => Promise.resolve({ usage: 1.003, limit: 1, remaining: 0 }))
  const [quota] = await withBoxCredit([noUsage(instance)], [instance], d)

  expect(quota?.windows[0]).toMatchObject({ usedPercent: 100, remainingUsd: 0 })
})

test('the window carries the key’s own limit', async () => {
  const instance = box('r1')
  const { deps: d } = deps(() => Promise.resolve({ usage: 0.12, limit: 0.3, remaining: 0.18 }))
  const [quota] = await withBoxCredit([noUsage(instance)], [instance], d)

  expect(quota?.windows[0]).toMatchObject({ usedPercent: 40, remainingUsd: 0.18, limitUsd: 0.3 })
})
