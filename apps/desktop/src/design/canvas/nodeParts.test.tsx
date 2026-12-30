import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactElement } from 'react'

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
const { EditableTitle, TextEditor } = await import('./nodeParts')

async function mount(element: ReactElement) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(async () => root.render(element))

  return {
    container,
    escape: (field: Element, init: { keyCode: number; isComposing: boolean; timeStamp: number }) =>
      act(async () => {
        const event = new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })

        for (const [key, value] of Object.entries(init))
          Object.defineProperty(event, key, { value })
        field.dispatchEvent(event as never)
      }),
    unmount: () => act(async () => root.unmount()),
  }
}

test('Escape that ends an IME composition keeps a canvas title open, and the next one cancels it', async () => {
  const { container, escape, unmount } = await mount(
    createElement(EditableTitle, {
      value: 'Sign in',
      placeholder: 'Screen',
      onChange: () => undefined,
    }),
  )

  await act(async () => {
    container
      .querySelector('span')!
      .dispatchEvent(new dom.MouseEvent('dblclick', { bubbles: true }) as never)
  })
  const field = container.querySelector('input')!

  // macOS sends the press that ends a composition twice, the second time as a plain Escape.
  await escape(field, { keyCode: 229, isComposing: true, timeStamp: 1000 })
  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 1000 })
  assert.equal(container.querySelectorAll('input').length, 1)

  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 1060 })
  assert.equal(container.querySelectorAll('input').length, 0)
  assert.equal(container.textContent, 'Sign in')

  await unmount()
})

test('Escape that ends an IME composition keeps canvas text open, and the next one cancels it', async () => {
  let canceled = 0
  const { container, escape, unmount } = await mount(
    createElement(TextEditor, {
      value: 'Welcome back',
      onCommit: () => undefined,
      onCancel: () => canceled++,
    }),
  )
  const field = container.querySelector('textarea')!

  await escape(field, { keyCode: 229, isComposing: true, timeStamp: 2000 })
  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 2000 })
  assert.equal(canceled, 0)

  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 2060 })
  assert.equal(canceled, 1)

  await unmount()
})
