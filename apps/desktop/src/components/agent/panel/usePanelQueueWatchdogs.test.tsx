import assert from 'node:assert/strict'

import { spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { Tab } from './model'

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

const { usePanelQueueWatchdogs } = await import('./usePanelQueueWatchdogs')
const { createRoot } = await import('react-dom/client')
const { api } = await import('../../../api')

const running = {
  id: 'task',
  sessionId: 'task',
  runtimeState: {
    state: 'active',
    schemaVersion: 2,
    actions: { send: true, cancel: true, steer: true },
  },
} as unknown as Tab

function Panel({ host }: { host: HTMLElement }) {
  usePanelQueueWatchdogs({
    activeId: running.id,
    activeTab: running,
    panelRootRef: { current: host },
    setTabs: () => null,
    tabsRef: { current: [running] },
    teamIdRef: { current: 'team' },
  } as never)

  return createElement('input')
}

/** A panel whose turn is running, with the message box focused. */
async function mount() {
  const cancel = spyOn(api, 'agentCancelRuntime').mockResolvedValue({
    status: 'cancelled',
  } as never)
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)

  await act(async () => root.render(createElement(Panel, { host })))
  const input = host.querySelector('input')

  assert.ok(input)
  input.focus()

  return {
    stops: () => cancel.mock.calls.length,
    /** One keydown at `timeStamp`; the input method's own carries `isComposing` and 229. */
    escapeAt: (timeStamp: number, composing = false) =>
      act(async () => {
        const event = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })

        for (const [key, value] of Object.entries({
          timeStamp,
          isComposing: composing,
          keyCode: composing ? 229 : 27,
        }))
          Object.defineProperty(event, key, { value })
        input.dispatchEvent(event)
      }),
    unmount: async () => {
      await act(async () => root.unmount())
      host.remove()
      cancel.mockRestore()
    },
  }
}

test('Escape that ends an IME composition leaves the turn running; the next one stops it', async () => {
  const panel = await mount()

  try {
    await panel.escapeAt(1000, true)
    // macOS sends the same press again once the composition has ended.
    await panel.escapeAt(1000)
    assert.equal(panel.stops(), 0)
    await panel.escapeAt(1060)
    assert.equal(panel.stops(), 1)
  } finally {
    await panel.unmount()
  }
})

test('Escape outside a composition stops the turn at once', async () => {
  const panel = await mount()

  try {
    await panel.escapeAt(5000)
    assert.equal(panel.stops(), 1)
  } finally {
    await panel.unmount()
  }
})
