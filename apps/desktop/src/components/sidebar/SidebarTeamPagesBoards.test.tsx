import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

// The real team sidebar is rendered here, with only its data sources stubbed: a Boards
// page that no component draws, or a link that leads elsewhere, must not pass for the
// team's Boards listed in the sidebar itself.
const now = '2026-01-01T00:00:00Z'
const summary = { botId: null, createdAt: now, updatedAt: now }
const noop = () => {
  /* Nothing is sent in these tests. */
}
const subscribe = () => noop
let role = 'EDITOR'

mock.module('../../api', () => ({
  api: {
    appSetDockBadge: async () => noop(),
    onTeamBoardChanges: subscribe,
    teamBoardsList: async () => [
      { ...summary, id: 'roadmap', title: 'Roadmap', folderId: 'planning' },
      { ...summary, id: 'okrs', title: 'Team OKRs', folderId: null },
    ],
    teamBoardFolders: async () => [{ id: 'planning', name: 'Planning' }],
    atlasListTeamMembers: async () => [{ id: 'me', role }],
  },
  parseAtlasError: () => ({}),
  decideErrorToast: () => ({}),
  isNotFound: () => false,
}))
mock.module('./agentSessions', () => ({ useAgentSessions: () => ({ data: [] }) }))
mock.module('./use-inbox-badge', () => ({ useInboxBadge: () => 0 }))
mock.module('./SidebarArchiveSection', () => ({ SidebarArchiveSection: () => null }))
mock.module('./SidebarInboxPage', () => ({ SidebarInboxPage: () => null }))
mock.module('./SidebarPageList', () => ({ SidebarPageList: () => null }))

const dom = new Window()

Object.assign(dom, {
  api: { onAgentChanges: subscribe, agentFollowChanges: async () => noop() },
})
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  getComputedStyle: dom.getComputedStyle.bind(dom),
  ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver,
  HTMLButtonElement: dom.HTMLButtonElement,
  SVGElement: dom.SVGElement,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { SidebarTeamPages } = await import('./SidebarTeamPages')
const { CurrentUserContext } = await import('../../hooks/useCurrentUser')

for (const as of ['EDITOR', 'VIEWER']) {
  test(`the team sidebar lists the team's Boards for a ${as}`, async () => {
    role = as
    const client = new QueryClient()
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)
    const selected: string[] = []
    const opened: string[] = []

    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <CurrentUserContext.Provider value={{ id: 'me' } as never}>
              <SidebarTeamPages
                page={3}
                onPage={noop}
                sections={[]}
                onScroll={noop}
                onOpenPath={(href) => opened.push(href)}
                listProps={{
                  scope: { kind: 'team', teamId: 'team' },
                  active: 'team.agent',
                  teamView: true,
                  newChatActive: true,
                  archivingIds: new Set<string>(),
                  isGroupCollapsed: () => false,
                  toggleGroup: noop,
                  favoriteMatch: noop,
                  canFavorite: () => false,
                  toggleFavorite: noop,
                  onItemMenu: noop,
                  onSelect: (key) => selected.push(key),
                }}
              />
            </CurrentUserContext.Provider>
          </QueryClientProvider>,
        )
      })
      await act(async () => {
        await client.refetchQueries()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      const tab = container.querySelector(
        '.sidebar-mode-switcher [role="tablist"] #sidebar-boards-tab',
      )
      const page = container.querySelector('#sidebar-boards-page')

      assert.ok(tab, 'Boards is a tab beside Bots, Tasks and Inbox')
      assert.ok(page, 'and a page of the sidebar')
      const row = (title: string) =>
        [...(page?.querySelectorAll('button') ?? [])].find((button) =>
          button.textContent.includes(title),
        )
      const folder = page?.querySelector('[data-team-board-folder="planning"]')

      assert.ok(folder?.textContent.includes('Planning'), 'the folder is listed in the sidebar')
      assert.ok(folder.contains(row('Roadmap') ?? null), 'with its board inside it')
      assert.ok(row('Team OKRs'), 'and the board in no folder after it')
      assert.equal(folder.contains(row('Team OKRs') ?? null), false)
      for (const label of ['New Board', 'New folder'])
        assert.equal(
          Boolean(page?.querySelector(`[aria-label="${label}"]`)),
          as === 'EDITOR',
          `${label} is offered to those who may edit`,
        )
      await act(async () => row('Roadmap')?.click())
      assert.deepEqual(opened, ['/teams/team/boards/roadmap'], 'a row opens its Board')
      await act(async () => (tab as unknown as HTMLElement).click())
      assert.deepEqual(selected, ['team.boards'], 'the tab opens the Boards page behind the list')
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
    }
  })
}
