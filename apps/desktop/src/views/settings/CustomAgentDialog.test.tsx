import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { LocalRuntimeState } from '../../api'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/CustomAgentDialog.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: { children: ReactNode }) => createElement('div', null, props.children),
}))

let local: Partial<LocalRuntimeState> | null = {}

mock.module('../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => local }))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
browser.Event = dom.Event
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const calls: unknown[] = []

Object.assign(dom, {
  api: {
    localRuntimeAllowRemoteCustomAgent: async (allowed: boolean) => {
      calls.push(allowed)

      return {}
    },
    localRuntimeSetCustomAgent: async () => {
      calls.push('saved')

      return {}
    },
  },
})

const { CustomAgentDialog } = await import('./CustomAgentDialog')
const { createRoot } = await import('react-dom/client')

test('adding from other devices is off until its owner turns it on, without saving the form', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = () => act(() => root.render(createElement(CustomAgentDialog, { onClose() {} })))
  const toggle = () => container.querySelector('[role="switch"]') as unknown as HTMLElement

  try {
    await render()
    assert.equal(toggle().getAttribute('aria-checked'), 'false')
    await act(async () => toggle().click())
    local = { customAgentRemote: true }
    await render()
    assert.equal(toggle().getAttribute('aria-checked'), 'true')
    await act(async () => toggle().click())
    assert.deepEqual(calls, [true, false])
  } finally {
    await act(() => root.unmount())
  }
})
