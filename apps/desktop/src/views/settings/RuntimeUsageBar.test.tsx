import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeQuota } from '../../types/runtime'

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

const { RuntimeUsageBar } = await import('./RuntimeUsageBar')
const { createRoot } = await import('react-dom/client')

const soon = () => new Date(Date.now() + 2 * 3_600_000 + 60_000).toISOString()
const quota = (usedPercent: number): RuntimeQuota => ({
  runtimeId: 'rt-1',
  provider: 'claude-code',
  fetchedAt: '2026-11-19T10:00:00Z',
  available: true,
  windows: [{ id: 'five_hour', label: '5-hour', usedPercent, resetsAt: soon() }],
})

/** The classes of the element that reads when the window resets. */
async function resetClasses(usedPercent: number, chip: boolean) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(createElement(RuntimeUsageBar, { quota: quota(usedPercent), chip })),
    )
    const text = [...container.querySelectorAll('span')].find(
      (span) => span.children.length === 0 && /2h 1m/u.test(span.textContent ?? ''),
    )

    assert.ok(text, 'the reset is shown')

    return `${text.className} ${text.parentElement?.className ?? ''}`
  } finally {
    await act(() => root.unmount())
  }
}

for (const chip of [true, false]) {
  const where = chip ? 'the composer chip' : 'a runtime picker'

  test(`in ${where}, a used-up window's reset reads in red`, async () => {
    const classes = await resetClasses(100, chip)

    assert.match(classes, /\btext-error\b/u)
    assert.doesNotMatch(classes, /\btext-tertiary\b/u)
  })

  test(`in ${where}, a window with room left keeps its reset quiet`, async () => {
    const classes = await resetClasses(87, chip)

    assert.match(classes, /\btext-tertiary\b/u)
    assert.doesNotMatch(classes, /\btext-error\b/u)
  })
}
