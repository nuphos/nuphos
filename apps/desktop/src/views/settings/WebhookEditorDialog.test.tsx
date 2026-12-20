import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { WebhookEvent } from '../../types/webhooks'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/WebhookEditorDialog.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: { title: string; children: ReactNode; footer: ReactNode }) =>
    createElement(
      'div',
      { role: 'dialog', 'aria-label': props.title },
      props.children,
      props.footer,
    ),
}))

const { WebhookEditorDialog } = await import('./WebhookEditorDialog')

async function render(events: WebhookEvent[]) {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(WebhookEditorDialog, {
        target: 'new',
        events,
        onClose: () => {
          /* The dialog is never closed in this test. */
        },
        onSubmit: () => Promise.resolve(),
      }),
    ),
  )

  return container
}

test('an event this build does not know still opens the dialog, shown by its name', async () => {
  // A newer backend lists an event this Desktop has no label for.
  const container = await render([
    'session.turn.completed',
    'session.not_yet_known' as WebhookEvent,
  ])
  const text = container.textContent ?? ''

  assert.ok(text.includes('Reply finished'), text)
  assert.ok(text.includes('session.not_yet_known'), text)
  assert.equal(container.querySelectorAll('code').length, 2)
})
