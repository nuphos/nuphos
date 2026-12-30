// What a failed cluster operation sends to PostHog. Only the PostHog client is
// fake. Every name, path and key is invented.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

type Message = { distinctId: string; event: string; properties: Record<string, unknown> }

/** Every argument given to the PostHog client's `capture`. */
const captured: Message[] = []

mock.module('posthog-node', {
  namedExports: {
    PostHog: class {
      capture(message: Message): void {
        captured.push(message)
      }
    },
  },
})
process.env.POSTHOG_KEY = 'phc_test'

const { initMainAnalytics, setAnalyticsTeam, setMainAnalyticsEnabled } =
  await import('../analytics.ts')
const { withCapture } = await import('./capture.ts')

setMainAnalyticsEnabled(true)
initMainAnalytics('9.8.7')
setAnalyticsTeam('team-1')

/** What a failed operation sent, after checking the caller got the same error. */
async function sentFor(error: unknown): Promise<Message> {
  captured.length = 0
  await assert.rejects(
    withCapture('pod_deleted', () => Promise.reject(error), { kind: 'Pod' }),
    (thrown) => thrown === error,
  )
  assert.equal(captured.length, 1)

  return captured[0]
}

/** The whole argument expected; only the random id and the duration are taken from `sent`. */
function expected(sent: Message, error_type: string): Message {
  const { duration_ms } = sent.properties

  assert.match(sent.distinctId, /^[0-9a-f-]{36}$/)
  assert.equal(typeof duration_ms, 'number')

  return {
    distinctId: sent.distinctId,
    event: 'pod_deleted',
    properties: { team_id: 'team-1', kind: 'Pod', ok: false, duration_ms, error_type },
  }
}

test("a failed operation reports the error's type and nothing it says", async () => {
  const message = 'pods "fake-pod" is forbidden on fake-host.example.test'
  const sent = await sentFor(
    Object.assign(new TypeError(message, { cause: new Error(message) }), { path: message }),
  )

  assert.deepEqual(sent, expected(sent, 'TypeError'))
})

test('a thrown value that is not an error sends none of it', async () => {
  const sent = await sentFor('fake thrown text')

  assert.deepEqual(sent, expected(sent, 'string'))
})
