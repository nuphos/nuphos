import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/InstructionsSection.test.tsx

const LISTING = {
  team: [{ id: '1', scope: 'team', title: 'Saved rule', content: 'Body', enabled: true }],
  personal: [],
  canManageTeam: true,
  limits: { snippetsPerScope: 20, contentLength: 4000, totalLength: 16_000 },
}

async function renderSection(
  listing: object,
  role: 'ADMINISTRATOR' | 'EDITOR',
  initialScope?: 'personal',
) {
  const dom = new Window()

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
          team: { id: 't', role } as never,
          initialScope,
        }),
      ),
    ),
  )

  return { container, unmount: () => act(() => root.unmount()) }
}

test('a backend without the scope switch still shows the saved instructions', async () => {
  // What a backend that predates the switch answers: no `off`.
  const { container, unmount } = await renderSection(LISTING, 'ADMINISTRATOR')

  assert.match(container.textContent, /Saved rule/)
  // Only the saved instruction's own toggle: none for the scope.
  assert.equal(container.querySelectorAll('[role="switch"]').length, 1)
  await unmount()
})

test('tells an editor why the team switch is disabled', async () => {
  const listing = { ...LISTING, off: { team: false, personal: false } }

  for (const [role, locked] of [
    ['EDITOR', true],
    ['ADMINISTRATOR', false],
  ] as const) {
    const { container, unmount } = await renderSection(listing, role)
    const toggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Turn off team Instructions"]',
    )

    assert.equal(toggle?.disabled, locked)
    assert.equal(/Only team administrators can change this/.test(container.textContent), locked)
    await unmount()
  }
})

const BOTH = { ...LISTING, personal: [{ ...LISTING.team[0], id: '2', title: 'My rule' }] }

test('opens on Team and switches to Personal inside the same page', async () => {
  const { container, unmount } = await renderSection(BOTH, 'ADMINISTRATOR')

  assert.match(container.textContent, /Saved rule/)
  assert.doesNotMatch(container.textContent, /My rule/)

  const personal = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Personal',
  )

  await act(() => personal?.click())
  assert.match(container.textContent, /My rule/)
  assert.doesNotMatch(container.textContent, /Saved rule/)
  await unmount()
})

test('opens on Personal when asked to', async () => {
  const { container, unmount } = await renderSection(BOTH, 'ADMINISTRATOR', 'personal')

  assert.match(container.textContent, /My rule/)
  assert.doesNotMatch(container.textContent, /Saved rule/)
  await unmount()
})
