import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AtlasTeam } from '../../types'

// Run with: cd apps/desktop && bun test src/views/settings/AgentMemoryCard.test.tsx

const { AgentMemoryCard } = await import('./AgentMemoryCard')

async function render(team: AtlasTeam) {
  const dom = new Window()
  const calls: unknown[][] = []

  Object.assign(dom, {
    api: {
      atlasSetTeamAgentMemory: async (...args: unknown[]) => {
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
    root.render(createElement(AgentMemoryCard, { team, onTeamUpdated: () => undefined })),
  )
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')

  return { container, toggle, calls, unmount: () => act(() => root.unmount()) }
}

const team = (over: Partial<AtlasTeam>): AtlasTeam => ({
  id: 'team-1',
  name: 'Workspace',
  role: 'ADMINISTRATOR',
  capabilities: { memory: true, cloudSearch: true },
  ...over,
})

test('an administrator turns agent memory off', async () => {
  const { toggle, calls, unmount } = await render(team({}))

  assert.equal(toggle?.getAttribute('aria-checked'), 'true')
  await act(() => toggle?.click())
  assert.deepEqual(calls, [['team-1', false]])
  await unmount()
})

test('a team with memory off shows it off and can turn it back on', async () => {
  const { toggle, calls, unmount } = await render(
    team({ capabilities: { memory: false, cloudSearch: true } }),
  )

  assert.equal(toggle?.getAttribute('aria-checked'), 'false')
  await act(() => toggle?.click())
  assert.deepEqual(calls, [['team-1', true]])
  await unmount()
})

test('an end-to-end encrypted team has it off and locked', async () => {
  const { container, toggle, unmount } = await render(
    team({ capabilities: { memory: false, cloudSearch: false } }),
  )

  assert.equal(toggle?.disabled, true)
  assert.match(container.textContent, /Always off in an end-to-end encrypted team\./)
  await unmount()
})
