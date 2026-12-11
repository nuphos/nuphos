import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

// A switch to Boards opens the board the team was last in (#6231): the real page, over
// a mocked API, with the memory the sidebar and a restart share.

const now = '2026-01-01T00:00:00Z'
const board = (id: string) => ({
  id,
  title: id,
  folderId: null,
  botId: null,
  createdAt: now,
  updatedAt: now,
})
const noop = () => {
  /* No updates are sent in these tests. */
}
const subscribe = () => noop
let listed = ['b1', 'b2']

mock.module('../api', () => ({
  api: {
    onTeamBoardChanges: subscribe,
    teamBoardsList: async () => listed.map(board),
    teamBoardFolders: async () => [],
    teamBoardGet: async (_teamId: string, id: string) => {
      if (!listed.includes(id)) throw Object.assign(new Error('gone'), { status: 404 })

      return { ...board(id), html: '' }
    },
    teamBoardItems: async () => [],
  },
  parseAtlasError: () => ({}),
  decideErrorToast: () => ({}),
  isNotFound: (error: unknown) => (error as { status?: number } | null)?.status === 404,
}))
mock.module('../hooks/useTeamMemberList', () => ({ useTeamMemberList: () => [] }))
mock.module('../hooks/useTheme', () => ({ useTheme: () => ({ resolved: 'light' }) }))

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
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { TeamBoardsPage } = await import('./TeamBoardsPage')
const { keepLastTeamBoard, lastTeamBoard } = await import('./sidebar/teamBoardView')

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)))

async function arrive(teamId: string, boardId = '') {
  const opened: string[] = []
  const container = dom.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const render = async (id: string) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <TeamBoardsPage
            teamId={teamId}
            currentUserId="me"
            boardId={id}
            onOpenBoard={(next) => opened.push(next)}
            onOpenConversation={noop}
          />
        </QueryClientProvider>,
      ),
    )
    await settle()
  }

  await render(boardId)

  return { opened, container, render, done: () => act(() => root.unmount()) }
}

test('a switch opens the board the team was last in', async () => {
  keepLastTeamBoard('T1', 'b2')
  const page = await arrive('T1')

  assert.deepEqual(page.opened, ['b2'], 'the page names the remembered board, not the list')
  assert.ok(page.container.querySelector('[aria-busy]'), 'not a frame of the list on the way')
  await page.done()
})

test('a team that never opened a board sees the list', async () => {
  const page = await arrive('T-fresh')

  assert.deepEqual(page.opened, [])
  await page.done()
})

test('each team lands on its own board, and the memory outlives the window', async () => {
  keepLastTeamBoard('T1', 'b1')
  keepLastTeamBoard('T2', 'b2')
  assert.equal(lastTeamBoard('T1'), 'b1')
  assert.equal(lastTeamBoard('T2'), 'b2')
  assert.equal(dom.localStorage.getItem('nuphos.teamBoards.lastBoard.T1'), 'b1')
  const page = await arrive('T2')

  assert.deepEqual(page.opened, ['b2'])
  await page.done()
})

test('opening a board is what the next switch remembers', async () => {
  const page = await arrive('T3', 'b1')

  assert.equal(lastTeamBoard('T3'), 'b1')
  await page.done()
})

test('a remembered board that is gone falls back to the list, quietly', async () => {
  listed = ['b1']
  keepLastTeamBoard('T4', 'b2')
  const page = await arrive('T4')

  assert.deepEqual(page.opened, ['b2'], 'it lands before the list is read')
  // The shell follows the page to the board, which the backend no longer has.
  await page.render('b2')
  assert.equal(page.opened.at(-1), '', 'back to the list')
  assert.equal(lastTeamBoard('T4'), null, 'and not landed on again')
  assert.ok(!page.container.textContent?.includes('This Board was deleted.'))
  await page.render('')
  assert.deepEqual(page.opened, ['b2', ''], 'the list stays')
  await page.done()
  listed = ['b1', 'b2']
})
