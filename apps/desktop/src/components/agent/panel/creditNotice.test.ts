import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import { creditCopy } from './agentBannerCopy.ts'
import { computerNotice } from './computerNotice.ts'
import {
  GIFT_MODEL,
  creditBoxes,
  creditLeftPercent,
  creditRunningLow,
  creditTone,
  creditUsedUp,
  formatCredit,
  freeCredit,
  giftQuotas,
  onGiftModel,
  quotaCredit,
} from './creditNotice.ts'
import { dismissCredit } from './creditSnooze.ts'
import { dismissDisk } from './diskSnooze.ts'

import type { AgentDevice } from '../../../api/device-types'
import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime'

const GB = 1024 ** 3
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()

function box(access: AgentDevice['access'], diskUsed = 100) {
  return {
    deviceId: 'd1',
    label: 'Pied Piper Box',
    access,
    metricsStatus: 'live' as const,
    metrics: {
      sampledAt: '2026-12-01T00:00:00Z',
      cpuPercent: 10,
      memory: { used: 2 * GB, total: 8 * GB },
      disk: { used: diskUsed * GB, total: 500 * GB },
    },
  }
}

const openCode = {
  provider: 'opencode',
  local: { box: { provider: 'instabox' } },
} as Pick<RuntimeInstance, 'provider' | 'local'>

function quota(usedPercent: number, remainingUsd: number): RuntimeQuota {
  return {
    runtimeId: 'r1',
    provider: 'opencode',
    fetchedAt: '2026-12-01T00:00:00Z',
    available: true,
    windows: [
      { id: 'free_credit', label: 'Free credit', usedPercent, resetsAt: null, remainingUsd },
    ],
  } as RuntimeQuota
}

function memoryStore() {
  const items = new Map<string, string>()

  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  } as unknown as Storage
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStore(), configurable: true })
})

test('the credit is read only for a Box’s OpenCode on the free model', () => {
  const reading = quota(82, 0.18)

  assert.deepEqual(freeCredit(openCode, reading, GIFT_MODEL), {
    remainingUsd: 0.18,
    usedPercent: 82,
  })
  assert.equal(freeCredit(openCode, reading, 'anthropic/claude-sonnet-5'), null)
  assert.equal(freeCredit(openCode, reading, undefined), null)
  assert.equal(
    freeCredit(
      { ...openCode, local: { ...openCode.local, box: undefined } } as never,
      reading,
      GIFT_MODEL,
    ),
    null,
  )
  assert.equal(freeCredit({ ...openCode, provider: 'codex' }, reading, GIFT_MODEL), null)
  assert.equal(freeCredit(openCode, { ...reading, windows: [] }, GIFT_MODEL), null)
  assert.equal(freeCredit(openCode, undefined, GIFT_MODEL), null)
})

test('low is $0.20 or 80% used; used up is under a cent or 100% used', () => {
  assert.equal(creditRunningLow({ remainingUsd: 0.21, usedPercent: 79 }), false)
  assert.equal(creditRunningLow({ remainingUsd: 0.2, usedPercent: 79 }), true)
  assert.equal(creditRunningLow({ remainingUsd: 0.5, usedPercent: 80 }), true)
  assert.equal(creditUsedUp({ remainingUsd: 0.01, usedPercent: 99 }), false)
  assert.equal(creditUsedUp({ remainingUsd: 0.009, usedPercent: 99.1 }), true)
  assert.equal(creditUsedUp({ remainingUsd: 0.05, usedPercent: 100 }), true)
})

test('the amount is rounded down to the cent, never more than is left', () => {
  assert.equal(formatCredit(0.18), '$0.18')
  assert.equal(formatCredit(0.29), '$0.29')
  assert.equal(formatCredit(0.189), '$0.18')
  assert.equal(formatCredit(0.009), '$0.00')
  assert.equal(formatCredit(-0.02), '$0.00')
  assert.equal(creditLeftPercent({ remainingUsd: 0.185, usedPercent: 81.5 }), 18)
  assert.equal(creditLeftPercent({ remainingUsd: 0.005, usedPercent: 99.5 }), 0)
})

test('used up outranks a full disk, which outranks low credit', () => {
  const low = { remainingUsd: 0.18, usedPercent: 82 }
  const out = { remainingUsd: 0, usedPercent: 100 }

  assert.equal(computerNotice(box('owner', 480), out)?.kind, 'creditOut')
  assert.equal(computerNotice(box('owner', 480), low)?.kind, 'disk')
  assert.deepEqual(computerNotice(box('owner'), low), {
    kind: 'creditLow',
    label: 'Pied Piper Box',
    deviceId: 'd1',
    ...low,
  })
  assert.equal(computerNotice({ ...box('owner'), outdated: 'desktop' }, out)?.kind, 'outdated')
  assert.equal(computerNotice(box('owner'), { remainingUsd: 0.5, usedPercent: 50 }), null)
  // A dismissed disk lets the low credit through.
  dismissDisk('d1', 96)
  assert.equal(computerNotice(box('owner', 480), low)?.kind, 'creditLow')
})

test('anyone the Box is shared with sees either, whether reported as use or manage', () => {
  const out = { remainingUsd: 0, usedPercent: 100 }

  assert.equal(computerNotice(box('manage'), out)?.kind, 'creditOut')
  assert.equal(computerNotice(box('use'), out)?.kind, 'creditOut')
  assert.equal(
    computerNotice(box('use'), { remainingUsd: 0.1, usedPercent: 90 })?.kind,
    'creditLow',
  )
})

test('low credit put away stays away for a day per Box, or until 10 more points are spent', () => {
  const at = (usedPercent: number, now = NOW) =>
    computerNotice(box('owner'), { remainingUsd: (100 - usedPercent) / 100, usedPercent })?.kind ??
    null

  dismissCredit('d1', 82, NOW)
  assert.equal(at(82), null)
  assert.equal(at(91.9), null)
  assert.equal(
    computerNotice({ ...box('owner'), deviceId: 'd2' }, { remainingUsd: 0.18, usedPercent: 82 })
      ?.kind,
    'creditLow',
  )
  // A snoozed low warning never hides used up.
  assert.equal(at(100), 'creditOut')
  dismissCredit('d1', 82, NOW - DAY)
  assert.equal(at(82), 'creditLow')
  dismissCredit('d1', 82, NOW)
  assert.equal(at(92), 'creditLow')
})

test('Connect a model opens the sign-in; a new chat with no credit switches runtime instead', () => {
  const connect = () => {}
  const switchAgent = () => {}

  assert.deepEqual(creditCopy('creditLow', 'Pied Piper Box', { connect, switchAgent }), {
    text: 'Pied Piper Box’s free model credit is running low.',
    action: { label: 'Connect a model', run: connect },
  })
  assert.deepEqual(creditCopy('creditOut', 'Pied Piper Box', { connect }), {
    text: 'Pied Piper Box’s free model credit is used up. Its free model can’t answer anymore.',
    action: { label: 'Connect a model', run: connect },
  })
  assert.deepEqual(creditCopy('creditOut', 'Pied Piper Box', { connect, switchAgent })?.action, {
    label: 'Switch runtime',
    run: switchAgent,
  })
  assert.equal(creditCopy('creditLow', 'Pied Piper Box', {}).action, null)
})

function agent(id: string, deviceLabel: string, onBox: boolean) {
  return {
    id,
    provider: 'opencode',
    label: 'OpenCode',
    local: { deviceLabel, ...(onBox ? { box: { provider: 'instabox' } } : {}) },
  } as RuntimeInstance
}

test('Billing lists each Box OpenCode whose usage still reports free credit', () => {
  const quotas = new Map([
    ['b', { ...quota(10, 0.9), runtimeId: 'b' }],
    ['a', { ...quota(100, 0), runtimeId: 'a' }],
    ['mine', { ...quota(10, 0.9), runtimeId: 'mine' }],
  ])
  const rows = creditBoxes(
    [
      agent('b', 'Pied Piper Box 2', true),
      agent('mine', 'Laptop', false),
      agent('a', 'Pied Piper Box', true),
      agent('none', 'Hooli Box', true),
    ],
    quotas,
  )

  assert.deepEqual(
    rows.map((row) => [row.box, row.credit.remainingUsd]),
    [
      ['Pied Piper Box', 0],
      ['Pied Piper Box 2', 0.9],
    ],
  )
})

test('the credit’s tone is the banner’s: plenty, running low, nearly spent, used up', () => {
  assert.equal(creditTone({ remainingUsd: 0.73, usedPercent: 27 }), 'ok')
  assert.equal(creditTone({ remainingUsd: 0.2, usedPercent: 80 }), 'warning')
  assert.equal(creditTone({ remainingUsd: 0.05, usedPercent: 95 }), 'danger')
  assert.equal(creditTone({ remainingUsd: 0.009, usedPercent: 99.1 }), 'exhausted')
})

test('the free model and its variants spend the credit; another model or none does not', () => {
  assert.equal(onGiftModel(GIFT_MODEL), true)
  assert.equal(onGiftModel(`${GIFT_MODEL}/high`), true)
  assert.equal(onGiftModel(`${GIFT_MODEL}-pro`), false)
  assert.equal(onGiftModel('anthropic/claude-sonnet-5'), false)
  assert.equal(onGiftModel(undefined), false)
})

test('the picker, the ranking and Billing keep the free credit only on the free model', () => {
  const claude = {
    runtimeId: 'c',
    provider: 'claude-code',
    fetchedAt: '2026-12-01T00:00:00Z',
    available: true,
    windows: [{ id: 'five_hour', label: '5h', usedPercent: 40, resetsAt: null }],
  } as RuntimeQuota
  const quotas = new Map([
    ['gift', { ...quota(100, 0), runtimeId: 'gift' }],
    ['moved', { ...quota(100, 0), runtimeId: 'moved' }],
    ['unknown', { ...quota(100, 0), runtimeId: 'unknown' }],
    ['c', claude],
  ])
  const models: Record<string, string> = { gift: GIFT_MODEL, moved: 'anthropic/claude-sonnet-5' }
  const gated = giftQuotas(quotas, (runtimeId) => models[runtimeId])

  assert.equal(quotaCredit(gated.get('gift'))?.usedPercent, 100)
  // Moved to a model of its own, or not yet known: nothing exhausted, nothing to rank down.
  assert.deepEqual(gated.get('moved')?.windows, [])
  assert.deepEqual(gated.get('unknown')?.windows, [])
  assert.equal(gated.get('c'), claude)
  // Nothing to gate: the same map, so nothing re-renders.
  const plain = new Map([['c', claude]])

  assert.equal(
    giftQuotas(plain, (runtimeId) => models[runtimeId]),
    plain,
  )
})

test('the credit carries the key’s limit when the backend sends one', () => {
  const reading = quota(40, 0.18)
  const window = reading.windows[0]

  assert.ok(window)
  assert.deepEqual(quotaCredit({ ...reading, windows: [{ ...window, limitUsd: 0.3 }] }), {
    remainingUsd: 0.18,
    usedPercent: 40,
    limitUsd: 0.3,
  })
  assert.equal(quotaCredit(reading)?.limitUsd, undefined)
})
