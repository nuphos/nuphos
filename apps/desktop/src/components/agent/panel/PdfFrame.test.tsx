import assert from 'node:assert/strict'

import { afterEach, test } from 'bun:test'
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

// A read that has not finished: the file is still coming.
Object.assign(dom, { api: { fileTransferReadOne: () => new Promise<never>(() => undefined) } })

const { PdfFrame } = await import('./MediaPreview')
const { createRoot } = await import('react-dom/client')

const source = { teamId: 't1', groupId: 'g1', fileId: 'f1', size: 42 }
let unmount: (() => Promise<void>) | undefined

afterEach(() => unmount?.())

async function show(docked: boolean) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(createElement(PdfFrame, { source, name: 'plan.pdf', docked }))
  })
  unmount = () => act(() => root.unmount())

  return container.querySelector('[role="status"]')
}

test('while a PDF is being read, the panel shows a spinner and the file name', async () => {
  const status = await show(true)

  assert.ok(status, 'a status line is shown')
  assert.equal(status.textContent, 'Loading plan.pdf')
  assert.ok(status.querySelector('svg.animate-spin'), 'a spinner turns beside the name')
  assert.ok(status.className.includes('text-tertiary'), 'readable on the light panel')
})

test('the lightbox wait is white on the dark backdrop', async () => {
  const status = await show(false)

  assert.ok(status, 'a status line is shown')
  assert.equal(status.textContent, 'Loading plan.pdf')
  assert.ok(status.querySelector('svg.animate-spin'), 'a spinner turns beside the name')
  assert.ok(status.className.includes('text-white/80'), 'readable on the dark lightbox')
})
