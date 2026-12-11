import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

const now = '2026-01-01T00:00:00Z'
const summary = { botId: null, createdAt: now, updatedAt: now }
const later = '2026-01-02T00:00:00Z'
const noop = () => {
  /* No updates are sent in these tests. */
}
const subscribe = () => noop

mock.module('../api', () => ({
  api: {
    onTeamBoardChanges: subscribe,
    teamBoardsList: async () => [
      { ...summary, id: 'nested', title: 'Nested board', folderId: 'planning' },
      { ...summary, id: 'orphan', title: 'Orphan board', folderId: null, updatedAt: later },
      { ...summary, id: 'bot', title: 'Bot board', folderId: null, botId: 'bot-1' },
    ],
    teamBoardFolders: async () => [{ id: 'planning', name: 'Planning' }],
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
const { ToolbarSlotsContext } = await import('../hooks/useToolbarControls')
const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
const { TeamBoardsList } = await import('./TeamBoardsList')
const { TeamBoardFrame } = await import('./TeamBoardFrame')

test('the main pane lists every board flat, newest change first, with no folder controls', async () => {
  const client = new QueryClient()
  const container = dom.document.createElement('div')
  // The host toolbar's two slots: the page's title on the left, its actions on the right.
  const left = dom.document.createElement('div') as unknown as HTMLElement
  const right = dom.document.createElement('div') as unknown as HTMLElement
  const tab = { tabId: 'tab', refreshKey: 0, pollTick: 0, isActive: true }
  const opened: string[] = []

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <WorkspaceTabContext.Provider value={tab}>
            <ToolbarSlotsContext.Provider value={{ left, right, setOccupied: noop }}>
              <TeamBoardsList teamId="team" onOpenBoard={(id) => opened.push(id)} />
            </ToolbarSlotsContext.Provider>
          </WorkspaceTabContext.Provider>
        </QueryClientProvider>,
      )
    })
    await act(async () => {
      await client.refetchQueries()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    const rows = [...container.querySelectorAll('[data-team-boards-list-row]')]

    assert.deepEqual(
      rows.map((row) => row.getAttribute('data-team-boards-list-row')),
      ['orphan', 'nested', 'bot'],
    )
    // The title is the toolbar's top row, as a chat's is: no header strip of the page's own.
    assert.equal(left.textContent, 'Boards3 Boards')
    assert.ok(!container.textContent.includes('3 Boards'))
    assert.ok(right.querySelector('button[aria-label="Reload"]'))
    assert.match(rows[1].textContent, /The team·Made /)
    assert.match(rows[2].textContent, /A Bot·Made /)
    assert.match(rows[0].textContent, /Changed /)
    // Folders are the sidebar's: no section, picker, name field or folder button here.
    assert.equal(container.querySelector('section'), null)
    assert.equal(container.querySelector('[role="combobox"]'), null)
    assert.equal(container.querySelector('input'), null)
    assert.ok(!container.textContent.includes('Planning'))
    assert.ok(!container.textContent.includes('New folder'))
    await act(async () => (rows[1] as unknown as HTMLElement).click())
    assert.deepEqual(opened, ['nested'])
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
  }
})

test('only the opaque board frame presenting the document nonce gets a port', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const nonce = 'fixture-document-nonce'
  const randomUUID = spyOn(crypto, 'randomUUID').mockReturnValue(
    nonce as ReturnType<typeof crypto.randomUUID>,
  )

  try {
    await act(async () => {
      root.render(
        <TeamBoardFrame
          teamId="team"
          boardId="board"
          title="Board"
          html="<p>Example</p>"
          items={undefined}
          theme="light"
        />,
      )
    })
    const frame = container.querySelector('iframe')

    assert.ok(frame)
    // The main sheet shows behind a page without a background of its own, in either theme.
    assert.ok(frame.className.includes('bg-surface-sheet'))
    assert.ok(!frame.className.includes('bg-white'))
    const postMessage = mock((_data: unknown, _origin: string, ports: MessagePort[]) => {
      ports.forEach((port) => port.close())
    })
    const frameWindow = { postMessage }

    Object.defineProperty(frame, 'contentWindow', { value: frameWindow })
    const ready = (source: object, origin: string, value: string) => {
      const event = new dom.Event('message')

      Object.assign(event, { source, origin, data: { nuphosBoardReady: value } })
      dom.dispatchEvent(event)
    }

    ready({}, 'null', nonce)
    ready(frameWindow, 'https://example.test', nonce)
    ready(frameWindow, 'null', 'other-document')
    assert.equal(postMessage.mock.calls.length, 0)
    ready(frameWindow, 'null', nonce)
    assert.equal(postMessage.mock.calls.length, 1)
    const first = postMessage.mock.calls[0]

    assert.ok(first)
    const [message, origin, ports] = first

    assert.deepEqual(message, { nuphosBoard: nonce, boardId: 'board', theme: 'light' })
    assert.equal(origin, '*')
    assert.equal(ports.length, 1)
  } finally {
    await act(async () => root.unmount())
    randomUUID.mockRestore()
    container.remove()
  }
})
