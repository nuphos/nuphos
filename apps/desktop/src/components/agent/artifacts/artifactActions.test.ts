import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { ArtifactVersion } from './artifactPayload.ts'

const toasts: { type: string; title: unknown }[] = []
let exported: { content: string; missing: string[] }

mock.module('../../ui/toast.ts', {
  namedExports: {
    toast: {
      success: (title: unknown) => toasts.push({ type: 'success', title }),
      error: (title: unknown) => toasts.push({ type: 'error', title }),
      apiError: (title: unknown) => toasts.push({ type: 'apiError', title }),
    },
  },
})
mock.module('./artifactExport.ts', {
  namedExports: { exportArtifact: () => Promise.resolve({ ...exported, fileName: 'a.html' }) },
})

const { saveToBoards } = await import('./artifactActions.ts')
const { MAX_BOARD_HTML } = await import('./artifactBoard.ts')

const version: ArtifactVersion = {
  artifactId: 'a1',
  toolCallId: 'call-1',
  version: 1,
  kind: 'html',
  title: 'Q3 plan',
  content: '<h1>raw</h1>',
}

const setup = () => {
  toasts.length = 0
  exported = { content: '<h1>exported</h1>', missing: [] }
}

test('a page over the cap is refused and nothing is created', async () => {
  setup()
  exported.content = 'x'.repeat(MAX_BOARD_HTML + 1)
  let created = 0

  await saveToBoards(
    () => {
      created++

      return Promise.resolve({})
    },
    'team',
    version,
  )
  assert.equal(created, 0)
  assert.deepEqual(toasts, [{ type: 'error', title: 'This page is too large to save to Boards' }])
})

test('the exported page is what is stored', async () => {
  setup()
  const inputs: unknown[] = []

  await saveToBoards(
    (_team, input) => {
      inputs.push(input)

      return Promise.resolve({})
    },
    'team',
    version,
  )
  assert.deepEqual(inputs, [{ title: 'Q3 plan', html: '<h1>exported</h1>' }])
  assert.deepEqual(toasts, [{ type: 'success', title: 'Saved to Boards' }])
})

test('a save from a chat names the artifact, and a second save says its Board was updated', async () => {
  setup()
  const inputs: unknown[] = []

  await saveToBoards(
    (_team, input) => {
      inputs.push(input)

      return Promise.resolve({ updated: true })
    },
    'team',
    version,
    'chat-1',
  )
  assert.deepEqual(inputs, [
    {
      title: 'Q3 plan',
      html: '<h1>exported</h1>',
      source: { sessionId: 'chat-1', artifactId: 'a1' },
    },
  ])
  assert.deepEqual(toasts, [{ type: 'success', title: 'Updated its Board' }])
})

test('a rejected create shows the failure toast', async () => {
  setup()
  await saveToBoards(() => Promise.reject(new Error('403')), 'team', version)
  assert.deepEqual(toasts, [{ type: 'apiError', title: 'Failed to save to Boards' }])
})

test('a second save while the first is pending is ignored', async () => {
  setup()
  let created = 0
  let release!: () => void
  const slow = () =>
    new Promise<{ updated?: boolean }>((resolve) => {
      created++
      release = () => resolve({})
    })
  const first = saveToBoards(slow, 'team', version)

  await new Promise((resolve) => setTimeout(resolve, 0))
  await saveToBoards(slow, 'team', version)
  release()
  await first
  assert.equal(created, 1)
})

test('what the page loads from the web and could not be inlined is reported', async () => {
  setup()
  exported.missing = ['https://cdn.example/lib.js']
  await saveToBoards(() => Promise.resolve({}), 'team', version)
  assert.deepEqual(
    toasts.map((x) => x.type),
    ['success', 'error'],
  )
  assert.equal(toasts[1]?.title, 'Saved without 1 thing it loads from the web')
})
