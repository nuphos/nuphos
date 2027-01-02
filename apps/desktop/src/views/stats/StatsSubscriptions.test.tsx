import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeInstance, RuntimeQuota, RuntimeQuotaWindow } from '../../types/runtime'

const instance = {
  id: 'rt-1',
  label: 'Claude Code',
  provider: 'claude-code',
  kind: 'development',
  status: 'active',
} as RuntimeInstance
let quotas = new Map<string, RuntimeQuota>()

mock.module('../../hooks/useRuntimeInstances', () => ({
  useRuntimeInstances: () => ({ instances: [instance], loading: false, error: null }),
}))
mock.module('../../hooks/useRuntimeQuotas', () => ({ useRuntimeQuotas: () => quotas }))
mock.module('../../hooks/useThisComputer', () => ({ useThisComputer: () => null }))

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

const { StatsSubscriptions } = await import('./StatsSubscriptions')
const { createRoot } = await import('react-dom/client')

/** The card's text for one window at the given use. */
async function card(usedPercent: number) {
  const window: RuntimeQuotaWindow = {
    id: 'seven_day',
    label: 'Weekly',
    hours: 168,
    usedPercent,
    resetsAt: null,
  }

  quotas = new Map([
    [
      instance.id,
      {
        runtimeId: instance.id,
        provider: 'claude-code',
        fetchedAt: '2026-11-19T10:00:00Z',
        available: true,
        windows: [window],
      },
    ],
  ])
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() => root.render(createElement(StatsSubscriptions, { teamId: 't' })))

    return container.textContent ?? ''
  } finally {
    await act(() => root.unmount())
  }
}

test('a used-up window reads Limit, as runtime details does', async () => {
  const text = await card(100)

  assert.match(text, /WeeklyLimit/u)
  assert.doesNotMatch(text, /% left/u)
})

test('a window just short of its limit reads what is left, floored', async () => {
  const text = await card(99.6)

  assert.match(text, /Weekly0% left/u)
  assert.doesNotMatch(text, /Limit/u)
  assert.match(await card(35.4), /Weekly64% left/u)
})
