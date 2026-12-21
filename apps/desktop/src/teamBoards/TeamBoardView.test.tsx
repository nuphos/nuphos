import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

import type { ArtifactVersion } from '../components/agent/artifacts/artifactPayload'

const now = '2026-01-01T00:00:00Z'
const noop = () => {
  /* No updates are sent in these tests. */
}
const subscribe = () => noop
const downloads: ArtifactVersion[] = []
const failures: string[] = []
let title = 'Launch plan'
let offline = false

mock.module('../api', () => ({
  api: {
    onTeamBoardChanges: subscribe,
    teamBoardGet: async () => ({
      id: 'board',
      title: 'Launch plan',
      botId: null,
      html: '<p>Example</p>',
      createdAt: now,
      updatedAt: now,
    }),
    teamBoardItems: async () => {
      if (offline) throw new Error('offline')

      return [{ id: 'a', version: 2, data: { title } }]
    },
  },
  parseAtlasError: () => ({}),
  decideErrorToast: () => ({}),
  isNotFound: () => false,
}))
mock.module('../hooks/useTheme', () => ({ useTheme: () => ({ resolved: 'light' }) }))
mock.module('../components/agent/artifacts/artifactActions', () => ({
  downloadArtifact: async (version: ArtifactVersion) => {
    downloads.push(version)
  },
}))
mock.module('../components/ui/toast', () => ({
  toast: { apiError: (message: string) => failures.push(message) },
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
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { TeamBoardView } = await import('./TeamBoardView')
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

test('a Viewer can export the Board with its latest items, and a failed read saves nothing', async () => {
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <TeamBoardView teamId="team" boardId="board" canEdit={false} onBack={noop} />
        </QueryClientProvider>,
      )
    })
    await act(settle)
    const button = container.querySelector('button[aria-label="Export"]')

    assert.ok(button)
    const click = () =>
      act(async () => {
        button.dispatchEvent(new dom.MouseEvent('click', { bubbles: true }))
        await settle()
      })

    // Changed on the server since the page loaded, with no push yet.
    title = 'Changed since the page loaded'
    await click()
    assert.equal(downloads.length, 1)
    assert.equal(downloads[0]?.kind, 'html')
    assert.equal(downloads[0]?.title, 'Launch plan')
    assert.ok(downloads[0]?.content.includes('<p>Example</p>'))
    assert.ok(downloads[0]?.content.includes(title))

    offline = true
    await click()
    assert.equal(downloads.length, 1)
    assert.deepEqual(failures, ['Could not prepare the download'])
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
  }
})
