import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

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

// React reads the DOM it runs in once, on import.
const { createRoot } = await import('react-dom/client')
const { EditMessageForm } = await import('./EditMessageForm')

test('Escape that ends an IME composition keeps the edit open, and the next one cancels it', async () => {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)
  let canceled = 0
  let reachedWindow = 0

  // The agent panel stops a running turn from a listener like this one.
  dom.addEventListener('keydown', () => reachedWindow++)

  await act(async () =>
    root.render(
      createElement(EditMessageForm, {
        text: 'Hello',
        onCancel: () => canceled++,
        onSend: () => undefined,
      }),
    ),
  )

  const escape = (init: { keyCode: number; isComposing: boolean; timeStamp: number }) =>
    act(async () => {
      const event = new dom.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })

      for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value })
      container.querySelector('textarea')!.dispatchEvent(event as never)
    })

  // macOS sends the press that ends a composition twice, the second time as a plain Escape.
  await escape({ keyCode: 229, isComposing: true, timeStamp: 1000 })
  await escape({ keyCode: 27, isComposing: false, timeStamp: 1000 })
  assert.equal(canceled, 0)
  assert.equal(reachedWindow, 0)

  await escape({ keyCode: 27, isComposing: false, timeStamp: 1060 })
  assert.equal(canceled, 1)

  await act(async () => root.unmount())
})
