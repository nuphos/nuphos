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
let sharing: Record<string, unknown> = {}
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
      ...sharing,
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

async function openBoard(teamWriter: boolean, board: Record<string, unknown> = {}) {
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  sharing = board
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TeamBoardView
          teamId="team"
          boardId="board"
          currentUserId="me"
          teamWriter={teamWriter}
          onBack={noop}
        />
      </QueryClientProvider>,
    )
  })
  await act(settle)
  const has = (selector: string) => Boolean(container.querySelector(selector))
  const find = (label: string) => container.querySelector(`button[aria-label="${label}"]`)

  return {
    button: find,
    click: async (label: string) => {
      for (let tries = 0; !find(label) && tries < 50; tries += 1) await act(settle)
      const button = find(label)

      assert.ok(button, `no ${label} button`)
      await act(async () => {
        button.dispatchEvent(new dom.MouseEvent('click', { bubbles: true }))
        await settle()
      })
    },
    toolbar: () => ({
      rename: has('[title="Launch plan — click to rename"]'),
      remove: has('button[aria-label="Delete Board"]'),
      share: has('button[aria-label="Who can see this Board"]'),
      label: ['Private', 'Team', 'Specific members'].find((label) =>
        [...container.querySelectorAll('span, button')].some(
          (node) => node.textContent.trim() === label,
        ),
      ),
    }),
    close: async () => {
      sharing = {}
      await act(async () => root.unmount())
      client.clear()
      container.remove()
    },
  }
}

async function toolbar(teamWriter: boolean, board: Record<string, unknown>) {
  const view = await openBoard(teamWriter, board)

  try {
    return view.toolbar()
  } finally {
    await view.close()
  }
}

test('a Viewer can export the Board with its latest items, and a failed read saves nothing', async () => {
  const view = await openBoard(false)
  const click = () => view.click('Export')

  try {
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
    await view.close()
  }
})

test('the Board itself, not the team role, says who renames, deletes and shares it', async () => {
  // A Viewer holding a private Board does everything with it.
  assert.deepEqual(
    await toolbar(false, {
      visibility: 'private',
      createdBy: 'me',
      access: 'edit',
      canShare: true,
      canDelete: true,
    }),
    { rename: true, remove: true, share: true, label: 'Private' },
  )
  // An Editor named with view access on someone else's Board only reads it.
  assert.deepEqual(
    await toolbar(true, {
      visibility: 'members',
      createdBy: 'someone',
      members: [{ userId: 'me', access: 'view' }],
      access: 'view',
      canShare: false,
      canDelete: false,
    }),
    { rename: false, remove: false, share: false, label: 'Specific members' },
  )
  // An Editor named with edit access changes the Board, yet only its holder deletes or shares it.
  assert.deepEqual(
    await toolbar(true, {
      visibility: 'members',
      createdBy: 'someone',
      members: [{ userId: 'me', access: 'edit' }],
      access: 'edit',
      canShare: false,
      canDelete: false,
    }),
    { rename: true, remove: false, share: false, label: 'Specific members' },
  )
  // A backend that names no access: the team role decides, and the Board is the team's.
  assert.deepEqual(await toolbar(true, {}), {
    rename: true,
    remove: true,
    share: false,
    label: 'Team',
  })
})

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
    const reads = itemReads

    // The button says Reload until the runners are read, so this waits for them.
    await view.click('Refresh data')
    assert.equal(view.button('Reload'), null)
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

test('Reload only reads for whoever cannot run the scripts, and on a Board without runners', async () => {
  const idle = [{ id: 'idle', running: false }]

  for (const [teamWriter, board, listed] of [
    [false, {}, idle],
    [true, {}, []],
    // Editing a Board is not enough: a Viewer holding their own does not run its scripts.
    [false, { visibility: 'private', createdBy: 'me', access: 'edit' }, idle],
    [true, { visibility: 'members', createdBy: 'someone', access: 'view' }, idle],
  ] as const) {
    reset([...listed])
    const view = await openBoard(teamWriter, board)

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
