import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeInstance, RuntimeQuota } from '../../types/runtime'

mock.module('../../hooks/useThisComputer', () => ({ useThisComputer: () => null }))
mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))

const token = { owner: 'riley', ownerName: 'Riley Chen', item: 'claude-work' }
let vault: { current: { owner: string; item: string }; token?: typeof token } | null = null

mock.module('./vaultTokens', () => ({ useRuntimeVaultToken: () => vault }))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { AgentUsageRow } = await import('./AgentUsageRow')
const { createRoot } = await import('react-dom/client')

const quota: RuntimeQuota = {
  runtimeId: 'rt-1',
  provider: 'claude-code',
  fetchedAt: '2026-11-19T10:00:00Z',
  available: true,
  windows: [
    { id: 'five_hour', label: '5-hour', hours: 5, usedPercent: 35.4, resetsAt: null },
    { id: 'seven_day', label: 'Weekly', hours: 168, usedPercent: 87, resetsAt: null },
  ],
}
const instance = {
  id: 'rt-1',
  label: 'Claude Code',
  provider: 'claude-code',
  status: 'active',
} as RuntimeInstance

/** The row's text and each bar's fill. */
async function render(element: ReturnType<typeof createElement>) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() => root.render(element))

    return {
      text: container.textContent ?? '',
      fills: [...container.querySelectorAll('[role="progressbar"] > *')].map(
        (bar) => (bar as unknown as HTMLElement).style.width,
      ),
    }
  } finally {
    await act(() => root.unmount())
  }
}

const hours = (values: number[]) => values.map((value, i) => ({ at: i * 3_600_000, value }))
const row = (q: RuntimeQuota, peak?: ReturnType<typeof hours>) =>
  render(
    createElement(AgentUsageRow, {
      teamId: 't',
      instance,
      quota: q,
      peak,
      selected: false,
      onSelect: () => null,
    }),
  )

test('the row lists what is left of every window, as runtime details does', async () => {
  const { text, fills } = await row(quota, hours([20, 40, 87]))

  assert.deepEqual(fills, ['64%', '13%'])
  assert.match(text, /5-hour64%.*Weekly13%/u)
  assert.doesNotMatch(text, /87%/u)
  assert.match(text, /–$/u)
})

test('each window says when it resets', async () => {
  const soon = new Date(Date.now() + 3 * 3_600_000 + 30 * 60_000).toISOString()
  const { text } = await row({
    ...quota,
    windows: [{ id: 'five_hour', label: '5-hour', hours: 5, usedPercent: 35.4, resetsAt: soon }],
  })

  assert.match(text, /5-hour64%.*resets in 3h 30m/u)
})

test('a window just short of its limit is not shown as used up', async () => {
  const nearly = {
    ...quota,
    windows: [{ id: 'seven_day', label: 'Weekly', hours: 168, usedPercent: 99.6, resetsAt: null }],
  }
  const { text } = await row(nearly)

  assert.match(text, /Weekly0%/u)
  assert.doesNotMatch(text, /Limit/u)
})

test('a used-up window reads Limit over an empty bar, and hours at a limit add up', async () => {
  const usedUp = {
    ...quota,
    windows: [{ id: 'seven_day', label: 'Weekly', hours: 168, usedPercent: 100, resetsAt: null }],
  }
  const { text, fills } = await row(usedUp, hours([60, 100, 100, 80, 100]))

  assert.deepEqual(fills, ['0%'])
  assert.match(text, /Limit/u)
  assert.match(text, /3 h$/u)
})

test('a runtime on a Vault token names whose it is, or that it is no longer shared', async () => {
  const line = async (next: typeof vault) => {
    vault = next

    return (await row(quota)).text
  }

  try {
    assert.match(await line({ current: token, token }), /Riley Chen’s Vault token/u)
    assert.match(
      await line({ current: token, token: { ...token, owner: 'me' } }),
      /Your Vault token/u,
    )
    assert.match(await line({ current: token }), /Token no longer shared/u)
    assert.doesNotMatch(await line(null), /Vault token|no longer shared/u)
  } finally {
    vault = null
  }
})

test('a runtime on a Vault token says its usage is not reported', async () => {
  const unreported = {
    ...quota,
    available: false,
    windows: [],
    reason: 'That computer has not reported usage yet',
  }

  try {
    vault = { current: token, token }
    const { text } = await row(unreported)

    assert.match(text, /Not reported/u)
    assert.doesNotMatch(text, /for Vault tokens|has not reported/u)
    vault = null
    assert.match((await row(unreported)).text, /has not reported usage yet/u)
  } finally {
    vault = null
  }
})
