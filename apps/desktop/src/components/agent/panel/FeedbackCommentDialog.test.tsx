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

const { createRoot } = await import('react-dom/client')
const { FeedbackCommentDialog } = await import('./conversationBanners')

test('the comment box says who can read the comment', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(createElement(FeedbackCommentDialog, { onClose: () => {}, onSubmit: () => {} })),
  )
  const box = dom.document.querySelector('textarea')
  const note = dom.document.getElementById(box?.getAttribute('aria-describedby') ?? '')

  assert.equal(
    note?.textContent,
    'The people who run your Nuphos service can read this comment. It isn’t end-to-end encrypted.',
  )

  await act(() => root.unmount())
})
