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
let runners: { id: string; running: boolean }[] = []
let runFailure = ''
const runs: string[] = []
let itemReads = 0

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
      itemReads += 1
      if (offline) throw new Error('offline')

      return [{ id: 'a', version: 2, data: { title } }]
    },
    teamBoardRunners: async () => runners,
    teamBoardRunnerRun: async (_team: string, _board: string, id: string) => {
      runs.push(id)
      if (runFailure) throw new Error(runFailure)
      runners = runners.map((runner) => (runner.id === id ? { id, running: true } : runner))
    },
  },
  parseAtlasError: (error: unknown) => ({ code: error instanceof Error ? error.message : '' }),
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

async function openBoard(canEdit: boolean) {
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TeamBoardView teamId="team" boardId="board" canEdit={canEdit} onBack={noop} />
      </QueryClientProvider>,
    )
  })
  await act(settle)

  return {
    button: (label: string) => container.querySelector(`button[aria-label="${label}"]`),
    click: async (label: string) => {
      const button = container.querySelector(`button[aria-label="${label}"]`)

      assert.ok(button, `no ${label} button`)
      await act(async () => {
        button.dispatchEvent(new dom.MouseEvent('click', { bubbles: true }))
        await settle()
      })
    },
    close: async () => {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
    },
  }
}

function reset(next: typeof runners) {
  runners = next
  runFailure = ''
  offline = false
  runs.length = 0
  failures.length = 0
}

test('an Editor refreshes the data: every idle runner starts, and the button shows the run', async () => {
  reset([
    { id: 'idle', running: false },
    { id: 'busy', running: true },
    { id: 'other', running: false },
  ])
  const view = await openBoard(true)

  try {
    assert.equal(view.button('Reload'), null)
    const reads = itemReads

    await view.click('Refresh data')
    assert.deepEqual(runs, ['idle', 'other'])
    assert.ok(itemReads > reads)
    assert.equal(view.button('Refresh data')?.getAttribute('aria-busy'), 'true')
    assert.deepEqual(failures, [])

    // Everything is running now, so there is nothing left to start.
    await view.click('Refresh data')
    assert.equal(runs.length, 2)
  } finally {
    await view.close()
  }
})

test('a run someone else started first is not an error, and any other refusal is', async () => {
  reset([{ id: 'idle', running: false }])
  const view = await openBoard(true)

  try {
    runFailure = 'board_runner_running'
    await view.click('Refresh data')
    assert.deepEqual(failures, [])

    runFailure = 'forbidden'
    await view.click('Refresh data')
    assert.deepEqual(failures, ['Refresh failed'])
    assert.equal(runs.length, 2)
  } finally {
    await view.close()
  }
})

test('Reload only reads for a Viewer, and on a Board without runners', async () => {
  for (const [canEdit, listed] of [
    [false, [{ id: 'idle', running: false }]],
    [true, []],
  ] as const) {
    reset([...listed])
    const view = await openBoard(canEdit)

    try {
      const reads = itemReads

      await view.click('Reload')
      assert.ok(itemReads > reads)
      assert.deepEqual(runs, [])
    } finally {
      await view.close()
    }
  }
})
