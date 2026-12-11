import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeControl } from './RuntimeSelector'
import type { RuntimeInstance } from '../../../types/runtime'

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

const { createRoot } = await import('react-dom/client')
const { FallbackSetupDialog } = await import('./FallbackSetupDialog')

// No other runtime is usable: the dialog says so, and offers the list to manage instead.
test('with no other runtime to take over, the dialog says so and leads to the runtime list', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const calls: string[] = []
  const runtime = { id: 'local_a', provider: 'claude-code', label: 'Claude Code in A' }

  await act(() =>
    root.render(
      createElement(FallbackSetupDialog, {
        open: true,
        runtime: runtime as unknown as RuntimeInstance,
        candidates: [],
        control: { value: null } as RuntimeControl,
        onClose: () => calls.push('close'),
        onManage: () => calls.push('manage'),
        onSave: async () => true,
      }),
    ),
  )
  const body = dom.document.body.textContent ?? ''

  assert.match(body, /No other runtime can take over\./)
  const manage = [...dom.document.body.querySelectorAll('button')].find(
    (button) => button.textContent === 'Manage runtimes',
  )

  assert.ok(manage)
  await act(async () => manage.click())
  assert.deepEqual(calls, ['close', 'manage'])

  await act(() => root.unmount())
})
