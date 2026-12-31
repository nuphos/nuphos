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
const { EditableTitle } = await import('./nodeParts')
const { RenamePageDialog } = await import('./dialogs')

async function mount(element: ReactElement) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(async () => root.render(element))

  return {
    container,
    enter: (field: Element, init: { keyCode: number; isComposing: boolean }) =>
      act(async () => {
        const event = new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })

        for (const [key, value] of Object.entries(init))
          Object.defineProperty(event, key, { value })
        field.dispatchEvent(event as never)
      }),
    type: (field: HTMLInputElement, text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          text,
        )
        field.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
      }),
    unmount: () => act(async () => root.unmount()),
  }
}

test('Enter that confirms an IME composition keeps a node title open, and the next one saves it', async () => {
  const saved: string[] = []
  const { container, enter, type, unmount } = await mount(
    createElement(EditableTitle, {
      value: 'Frame',
      placeholder: 'Untitled',
      onChange: (next: string) => saved.push(next),
    }),
  )

  await act(async () => {
    container
      .querySelector('span')!
      .dispatchEvent(new dom.MouseEvent('dblclick', { bubbles: true }) as never)
  })
  const field = container.querySelector('input')!

  await type(field, 'Sign in')

  // Enter that confirms a word arrives while the input method is still composing.
  await enter(field, { keyCode: 229, isComposing: true })
  await enter(field, { keyCode: 229, isComposing: false })
  assert.equal(container.querySelector('input')?.value, 'Sign in')
  assert.deepEqual(saved, [])

  await enter(field, { keyCode: 13, isComposing: false })
  assert.equal(container.querySelectorAll('input').length, 0)
  assert.deepEqual(saved, ['Sign in'])

  await unmount()
})

test('Enter that confirms an IME composition does not submit the rename dialog, the next one does', async () => {
  const saved: string[] = []
  const { enter, type, unmount } = await mount(
    createElement(RenamePageDialog, {
      name: 'Page 1',
      onClose: () => undefined,
      onSave: (name: string) => saved.push(name),
    }),
  )
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!

  await type(field, 'Checkout')

  await enter(field, { keyCode: 229, isComposing: true })
  await enter(field, { keyCode: 229, isComposing: false })
  assert.deepEqual(saved, [])

  await enter(field, { keyCode: 13, isComposing: false })
  assert.deepEqual(saved, ['Checkout'])

  await unmount()
})
