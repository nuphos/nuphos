import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Each dismissal sent: [sessionId, requestId, teamId, resolution, reason].
const sent: unknown[][] = []

// The reason field's voice input reads the team role, which needs no query client here.
mock.module('../../hooks/useTeamRole', () => ({ useTeamRole: () => 'ADMINISTRATOR' }))
const bridge = {
  onAgentEvent: () => () => {},
  agentResolveDecision: (...args: unknown[]) => {
    sent.push(args)

    return Promise.resolve({ ok: true, resolved: true })
  },
}

const { DismissQuestionButton } = await import('./DismissQuestionButton')

test('"Dismiss question" asks for an optional reason, and sends it, trimmed, with the dismissal', async () => {
  const dom = new Window()

  Object.assign(dom, { api: bridge })
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const field = () =>
    container.querySelector(
      'input[aria-label="Reason (optional)"]',
    ) as unknown as HTMLInputElement | null
  const click = (label: string) =>
    act(async () => {
      const buttons = [...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]

      buttons.find((item) => item.textContent === label)?.click()
    })

  try {
    await act(() =>
      root.render(
        createElement(DismissQuestionButton, {
          teamId: 'team',
          sessionId: 'session',
          requestId: 'request',
        }),
      ),
    )
    // Nothing is sent by opening the field.
    assert.equal(field(), null)
    await click('Dismiss question')
    assert.notEqual(field(), null)
    assert.equal(field()?.maxLength, 1_000)
    assert.deepEqual(sent, [])

    // Left empty, it dismisses without a reason.
    await click('Dismiss↵')
    assert.deepEqual(sent, [['session', 'request', 'team', 'dismissed', undefined]])

    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

      setValue?.call(field(), '  Already handled by email  ')
      field()?.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
    await click('Dismiss↵')
    assert.deepEqual(sent[1], [
      'session',
      'request',
      'team',
      'dismissed',
      'Already handled by email',
    ])

    // The link closes the field again, with nothing more sent.
    await click('Dismiss question')
    assert.equal(field(), null)
    assert.equal(sent.length, 2)
    await act(() => root.unmount())
  } finally {
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})
