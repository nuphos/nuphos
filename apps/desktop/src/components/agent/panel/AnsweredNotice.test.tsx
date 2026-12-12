import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

mock.module('../MessageResponse', () => ({
  MessageResponse: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))
const { AnsweredNotice } = await import('./AnsweredNotice')

test('opening an answered card without its tool call shows the full original and choices', async () => {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const question = 'Proceed?'
  const body = 'x'.repeat(600)

  await act(() =>
    root.render(
      createElement(AnsweredNotice, {
        notice: {
          requestId: 'q1',
          answeredBy: 'Sam',
          question,
          body,
          options: [],
          answers: [{ question, answer: 'Yes' }],
        },
        sentAt: '2026-12-12T00:00:00Z',
        snapshot: { body: `${body}original tail`, options: [['Yes', 'No']] },
      }),
    ),
  )
  const line = container.querySelector('button')

  assert.ok(line)
  assert.equal(line.getAttribute('aria-expanded'), 'false')
  await act(() => line.click())
  assert.equal(line.getAttribute('aria-expanded'), 'true')
  assert.match(container.textContent ?? '', /original tail/)
  assert.match(container.textContent ?? '', /No/)
  assert.equal(container.querySelectorAll('button').length, 1)
  await act(() => root.unmount())
})
