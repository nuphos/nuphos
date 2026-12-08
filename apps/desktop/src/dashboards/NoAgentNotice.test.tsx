import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentDeviceList } from '../api/device-types'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const ASK_ADMIN = 'Ask a team admin to add a team runtime.'
let devices: AgentDeviceList = { devices: [] }

mock.module('../views/settings/useAgentDevices', () => ({
  useAgentDevices: () => ({ list: devices, error: false, reload: () => {} }),
}))
mock.module('../views/settings/AddAgentDialog', () => ({ AddAgentDialog: () => null }))

const { NoAgentNotice } = await import('./NoAgentNotice')
const { createRoot } = await import('react-dom/client')

async function shown(list: AgentDeviceList) {
  devices = list
  const container = dom.document.createElement('div')
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(createElement(NoAgentNotice, { teamId: 'team-hooli', message: ASK_ADMIN })),
  )
  const text = container.textContent ?? ''

  await act(() => root.unmount())

  return text
}

test('a team admin on a backend with Boxes is offered a computer from Nuphos', async () => {
  const text = await shown({ devices: [], boxAvailable: true, canCreateBox: true })

  assert.match(text, /Rent a computer from Nuphos/)
})

test('a team admin on a backend without Boxes reads the message instead', async () => {
  const text = await shown({ devices: [], boxAvailable: false, canCreateBox: true })

  assert.equal(text, ASK_ADMIN)
})
