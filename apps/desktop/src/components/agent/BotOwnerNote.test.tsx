import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { Pickable } from './PersonFace'

const NOTE = 'The Bot’s owner can view this chat.'

const dom = new Window()
// The app's modules read browser globals as they load: every one the window has, once.
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

test('the owner note fills a live region that was there before the pick', async () => {
  const { BotOwnerNote } = await import('./BotOwnerNote')
  const { createRoot } = await import('react-dom/client')
  const container = (dom.document as unknown as Document).createElement('div')
  const root = createRoot(container)
  const own: Pickable = { id: 'own-bot', name: 'Scout', email: '', avatarURL: '' }
  const teammates: Pickable = { id: 'mate-bot', name: 'Pixel · Lin', email: '', avatarURL: '' }
  const pick = (picked: Pickable[]) =>
    act(() => root.render(createElement(BotOwnerNote, { picked, teammateBots: [teammates] })))
  const region = () => container.querySelector('[role="status"][aria-live="polite"]')

  try {
    await pick([])
    const before = region()

    assert.ok(before, 'the region is there with nothing picked')
    assert.equal(before.textContent, '', 'and empty')
    assert.equal(before.className, 'sr-only', 'and out of the layout')
    await pick([own])
    assert.equal(before.textContent, '', 'your own Bot')
    await pick([own, teammates])
    assert.equal(before.textContent, NOTE, "a teammate's Bot")
    assert.equal(before.classList.contains('sr-only'), false, 'the note is visible')
    assert.equal(region() === before, true, 'in the same region')
    await pick([own])
    assert.equal(before.textContent, '', 'unpicked again')
  } finally {
    await act(() => root.unmount())
  }
})
