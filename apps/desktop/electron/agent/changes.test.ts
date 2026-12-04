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
mock.module('./notify.ts', { namedExports: { broadcast: () => undefined } })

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
