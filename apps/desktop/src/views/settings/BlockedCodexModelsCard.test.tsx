import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AtlasTeam } from '../../types'

// Run with: cd apps/desktop && bun test src/views/settings/BlockedCodexModelsCard.test.tsx

const { BlockedCodexModelsCard } = await import('./BlockedCodexModelsCard')

async function render(team: AtlasTeam) {
  const dom = new Window()
  const calls: unknown[][] = []

  Object.assign(dom, {
    api: {
      atlasSetTeamBlockedCodexModels: async (...args: unknown[]) => {
        calls.push(args)

        return team
      },
    },
  })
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

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(BlockedCodexModelsCard, { team, onTeamUpdated: () => {} }),
      ),
    ),
  )

  return { container, calls, unmount: () => act(() => root.unmount()) }
}

const team = (over: Partial<AtlasTeam>): AtlasTeam => ({
  id: 'team-1',
  name: 'Workspace',
  role: 'ADMINISTRATOR',
  blockedCodexModels: ['gpt-5-codex'],
  ...over,
})

test('an admin unblocks a model by removing it from the list', async () => {
  const { container, calls, unmount } = await render(team({}))

  assert.ok(container.textContent?.includes('gpt-5-codex'))
  await act(() => container.querySelector<HTMLButtonElement>('li button')?.click())
  assert.deepEqual(calls, [['team-1', []]])
  await unmount()
})

test('a member sees the list but no way to change it', async () => {
  const { container, unmount } = await render(team({ role: 'VIEWER' }))

  assert.ok(container.textContent?.includes('gpt-5-codex'))
  assert.equal(container.querySelector('input'), null)
  assert.equal(container.querySelector('li button'), null)
  await unmount()
})
