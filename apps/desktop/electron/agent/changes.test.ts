import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

mock.module('../client-version.ts', {
  namedExports: { CLIENT_VERSION_HEADER: 'x-test', CLIENT_VERSION_VALUE: 'test' },
})
mock.module('./http.ts', {
  namedExports: {
    agentAccount: async () => ({
      api: 'https://a.example.test',
      token: 'tok',
      signal: new AbortController().signal,
    }),
  },
})
const broadcast = mock.fn((_channel: string, _payload: unknown) => true)

mock.module('./notify.ts', { namedExports: { broadcast } })

const { followAgentChanges, unfollowAgentChanges } = await import('./changes.ts')

const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 10))
}

test('a team the backend refuses is not asked for again until a window follows it again', async () => {
  const fetched = mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 'forbidden' } }, { status: 403 }),
  )

  try {
    followAgentChanges('gone')
    await until(() => fetched.mock.callCount() > 0)
    // Long enough for the first retry, which comes after 1 s.
    await new Promise((r) => setTimeout(r, 1_200))
    assert.equal(fetched.mock.callCount(), 1)

    followAgentChanges('gone')
    await until(() => fetched.mock.callCount() > 1)
    assert.equal(fetched.mock.callCount(), 2)
  } finally {
    unfollowAgentChanges('gone')
    fetched.mock.restore()
  }
})

test('the team stream relays Boards events and preserves conversation changes', async () => {
  broadcast.mock.resetCalls()
  const events = [
    ['board-change', { boardId: 'board' }],
    ['board-folder-change', { folderId: 'folder' }],
    ['board-change', { sessionId: 'must-not-relay' }],
    ['board-folder-change', { sessionId: 'must-not-relay' }],
    ['message', { sessionId: 'chat' }],
    ['message', { sessionId: 'group', groupPhotoChanged: true }],
    ['message', { sessionId: 'done' }],
  ]
  const fetched = mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        events
          .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          .join(''),
      ),
  )

  try {
    followAgentChanges('team')
    await until(() =>
      broadcast.mock.calls.some(
        ({ arguments: [, payload] }) => (payload as { sessionId?: string }).sessionId === 'done',
      ),
    )
    assert.deepEqual(
      broadcast.mock.calls
        .map((call) => call.arguments)
        .filter(([, payload]) => (payload as { sessionId?: string | null }).sessionId !== null),
      [
        ['teamBoards:changed', { teamId: 'team', boardId: 'board' }],
        ['teamBoards:changed', { teamId: 'team' }],
        ['agent:changes', { teamId: 'team', sessionId: 'chat' }],
        ['agent:changes', { teamId: 'team', sessionId: 'group', groupPhotoChanged: true }],
        ['agent:changes', { teamId: 'team', sessionId: 'done' }],
      ],
    )
  } finally {
    unfollowAgentChanges('team')
    fetched.mock.restore()
  }
})

test('a backend without the push is asked again, so its chats keep polling', async () => {
  const fetched = mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 'not_found' } }, { status: 404 }),
  )

  try {
    followAgentChanges('old')
    // Long enough for the first retry, which comes after 1 s.
    await new Promise((r) => setTimeout(r, 1_200))
    assert.ok(fetched.mock.callCount() > 1)
  } finally {
    unfollowAgentChanges('old')
    fetched.mock.restore()
  }
})
