import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  location: dom.location,
  HTMLElement: dom.HTMLElement,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })
Object.assign(dom, { api: { atlasListDiscoverableTeams: async () => [] } })

// Only the Escape listener is under test; the sidebar preview stays out.
mock.module('../components/sidebar/SidebarNamePreview', () => ({ SidebarNamePreview: () => null }))

const { CreateOrJoinTeamView } = await import('./CreateOrJoinTeamView')

const escape = (init: { keyCode: number; isComposing: boolean; timeStamp: number }) =>
  act(async () => {
    const event = new dom.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })

    for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value })
    document.body.dispatchEvent(event as never)
  })

test('Escape that ends an IME composition keeps the page, and the next one leaves it', async () => {
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)
  let closed = 0

  await act(async () =>
    root.render(
      createElement(CreateOrJoinTeamView, {
        user: { id: 'me', name: 'Ada', email: 'ada@example.com' } as never,
        onClose: () => closed++,
        onJoin: () => Promise.resolve(),
        onCreate: () => Promise.resolve(),
      }),
    ),
  )

  // macOS sends the press that ends a composition twice, the second time as a plain Escape.
  await escape({ keyCode: 229, isComposing: true, timeStamp: 1000 })
  await escape({ keyCode: 27, isComposing: false, timeStamp: 1000 })
  assert.equal(closed, 0)

  await escape({ keyCode: 27, isComposing: false, timeStamp: 1060 })
  assert.equal(closed, 1)

  await act(async () => root.unmount())
})
