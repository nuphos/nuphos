import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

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

// The avatar loads its face from the app; the chip only needs it in place.
void mock.module('../../components/agent/AgentAvatar', () => ({ AgentAvatar: () => null }))

const { ConfirmCard } = await import('./PointCards')

// The HUD takes the mouse only over these (PointHud); anywhere else clicks reach the app below.
const CAPTURES = '[data-point-card], [role="listbox"]'
const noop = () => null

test('the open target menu leaves nothing over the screen that the HUD lets clicks through', async () => {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)

  await act(async () =>
    root.render(
      createElement(
        'div',
        { 'data-point-card': '' },
        createElement(ConfirmCard, {
          team: 'Acme',
          thumbnail: 'data:image/png;base64,',
          question: 'Why?',
          onChange: noop,
          task: null,
          bots: [{ id: 'bot-1', name: 'Ops Helper' } as never],
          target: 'new',
          onTarget: noop,
          onSend: noop,
        }),
      ),
    ),
  )
  const trigger = document.querySelector('[aria-label="Send to"]')

  assert.ok(trigger)
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'click'])
      trigger.dispatchEvent(new dom.PointerEvent(type, { bubbles: true, button: 0 }) as never)
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  assert.ok(document.querySelector('[role="listbox"]'), 'the menu is open')
  // A modal menu lays a fixed full-window (inset) backdrop under it, which matches neither.
  const covers = [...document.querySelectorAll<HTMLElement>('body *')].filter(
    (el) => el.style.position === 'fixed' && el.style.inset !== '' && !el.closest(CAPTURES),
  )

  assert.deepEqual(covers, [])
  await act(async () => root.unmount())
})

test('the capsule is one row: no header, no Cancel, and Send waits for a question', async () => {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)
  const sent: string[] = []
  const render = (question: string) =>
    root.render(
      createElement(ConfirmCard, {
        team: 'Acme',
        thumbnail: 'data:image/png;base64,',
        question,
        onChange: noop,
        task: null,
        bots: null,
        target: 'new',
        onTarget: noop,
        onSend: () => sent.push(question),
      }),
    )

  await act(async () => render(' '))
  const send = host.querySelector<HTMLButtonElement>('[aria-label="Send"]')

  assert.ok(send?.disabled, 'nothing to send yet')
  // With nowhere else to send it, there is no chip; nor a header or a Cancel button.
  assert.equal(host.querySelector('[aria-label="Send to"]'), null)
  assert.equal(host.querySelectorAll('button').length, 1)
  await act(async () => render('Why?'))
  const field = host.querySelector('textarea')

  assert.equal(document.activeElement, field, 'the question takes focus')
  await act(async () => {
    field?.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as never)
  })
  assert.deepEqual(sent, ['Why?'])
  await act(async () => root.unmount())
})
