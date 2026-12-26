import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/InstructionsSection.test.tsx

test('a backend without the scope switch still shows the saved instructions', async () => {
  const dom = new Window()
  // What a backend that predates the switch answers: no `off`.
  const listing = {
    team: [{ id: '1', scope: 'team', title: 'Saved rule', content: 'Body', enabled: true }],
    personal: [],
    canManageTeam: true,
    limits: { snippetsPerScope: 20, contentLength: 4000, totalLength: 16_000 },
  }

  Object.assign(dom, { api: { atlasListInstructions: () => Promise.resolve(listing) } })
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    location: dom.location,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const { InstructionsSection } = await import('./InstructionsSection')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(InstructionsSection, {
          team: { id: 't', role: 'ADMINISTRATOR' } as never,
          scope: 'team',
        }),
      ),
    ),
  )

  assert.match(container.textContent, /Saved rule/)
  // Only the saved instruction's own toggle: none for the scope.
  assert.equal(container.querySelectorAll('[role="switch"]').length, 1)
  await act(() => root.unmount())
})
