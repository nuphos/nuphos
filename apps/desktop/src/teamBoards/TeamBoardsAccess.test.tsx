import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

const now = '2026-01-01T00:00:00Z'
const summary = { botId: null, createdAt: now, updatedAt: now }
const noop = () => {
  /* No updates are sent in these tests. */
}
const subscribe = () => noop
const folders = [{ id: 'planning', name: 'Planning' }]
const boards = [
  { ...summary, id: 'mine', title: 'Mine', visibility: 'private', access: 'edit' },
  { ...summary, id: 'shared', title: 'Shared', visibility: 'members', access: 'view' },
  { ...summary, id: 'team', title: 'Everyone', visibility: 'team', access: 'view' },
]

mock.module('../api', () => ({
  api: {
    onTeamBoardChanges: subscribe,
    teamBoardsList: async () => boards,
    teamBoardFolders: async () => folders,
  },
  parseAtlasError: () => ({}),
  decideErrorToast: () => ({}),
  isNotFound: () => false,
}))

const dom = new Window()

Object.assign(dom, {
  api: {
    onAgentChanges: subscribe,
    agentFollowChanges: async () => noop(),
    onTeamBoardChanges: subscribe,
  },
})
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { TeamBoardsList } = await import('./TeamBoardsList')

test("a Board that is not the team's carries its mark, and its own access decides who moves it", async () => {
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    // A Viewer: no folder of the team's to manage, yet the private Board is theirs to move.
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <TeamBoardsList teamId="team" teamWriter={false} onOpenBoard={noop} />
        </QueryClientProvider>,
      )
    })
    await act(async () => {
      await client.refetchQueries()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    const row = (title: string) => {
      const item = [...container.querySelectorAll('li')].find((li) =>
        li.textContent.includes(title),
      )

      assert.ok(item, title)

      return {
        mark: item.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null,
        movable: Boolean(item.querySelector('[role="combobox"]')),
      }
    }

    assert.deepEqual(row('Mine'), { mark: 'Private', movable: true })
    assert.deepEqual(row('Shared'), { mark: 'Specific members', movable: false })
    assert.deepEqual(row('Everyone'), { mark: null, movable: false })
    assert.equal(
      [...container.querySelectorAll('button')].some((b) => b.textContent === 'New folder'),
      false,
    )
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
  }
})
