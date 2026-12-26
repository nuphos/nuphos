import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { InstructionListing } from '../../types/instructions'

// Run with: cd apps/desktop && bun test src/views/settings/InstructionsSection.test.tsx

const listing = {
  team: [{ id: 't1', title: 'Team rule', content: 'a', enabled: true }],
  personal: [{ id: 'p1', title: 'My rule', content: 'b', enabled: true }],
  canManageTeam: false,
  limits: { snippetsPerScope: 10 },
} as unknown as InstructionListing

mock.module('../../hooks/useInstructions', () => ({
  useInstructions: () => ({ listing, loading: false, failed: false, refresh: () => {} }),
}))
mock.module('./useAdminName', () => ({ useAdminName: () => null }))

const { InstructionsSection } = await import('./InstructionsSection')

async function render(initialScope?: 'team' | 'personal') {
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
      createElement(InstructionsSection, {
        team: { id: 'team1' } as never,
        initialScope,
      }),
    ),
  )

  return container
}

test('opens on Team and switches to Personal inside the same page', async () => {
  const container = await render()

  assert.match(container.textContent ?? '', /Team rule/)
  assert.doesNotMatch(container.textContent ?? '', /My rule/)

  const personal = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Personal',
  )

  await act(() => {
    personal?.click()
  })
  assert.match(container.textContent ?? '', /My rule/)
  assert.doesNotMatch(container.textContent ?? '', /Team rule/)
})

test('opens on Personal when asked to', async () => {
  const container = await render('personal')

  assert.match(container.textContent ?? '', /My rule/)
})
