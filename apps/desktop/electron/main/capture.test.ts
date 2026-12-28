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
async function sentFor(message: string): Promise<Message> {
  // The text is also in the stack, the cause and a field, none of which may be sent.
  const error = Object.assign(new Error(message, { cause: new Error(message) }), { path: message })
  const { stack } = error

  captured.length = 0
  await assert.rejects(
    withCapture('pod_deleted', () => Promise.reject(error), { kind: 'Pod' }),
    (thrown) => thrown === error && error.message === message && error.stack === stack,
  )
  assert.equal(captured.length, 1)

  return captured[0]
}

/** The whole argument expected; only the random id and the duration are taken from `sent`. */
function expected(sent: Message, error: string): Message {
  const { duration_ms } = sent.properties

  assert.match(sent.distinctId, /^[0-9a-f-]{36}$/)
  assert.equal(typeof duration_ms, 'number')

  return {
    distinctId: sent.distinctId,
    event: 'pod_deleted',
    properties: { team_id: 'team-1', kind: 'Pod', ok: false, duration_ms, error },
  }
}

test('a failed operation is reported without paths, emails or keys, and rethrown as it was', async () => {
  const cases = [
    [
      'spawnSync /Users/jane.doe/google-cloud-sdk/bin/gke-gcloud-auth-plugin ENOENT',
      'spawnSync [redacted_path] ENOENT',
    ],
    [
      'pods "web-1" is forbidden: User "jane.doe@example.com" cannot delete resource "pods"',
      'pods "web-1" is forbidden: User "[redacted_email]" cannot delete resource "pods"',
    ],
    ['exec plugin failed: token=made-up-value', 'exec plugin failed: token=[redacted]'],
  ]

  const sent: Message[] = []

  for (const [message] of cases) sent.push(await sentFor(message))
  assert.deepEqual(
    sent,
    cases.map(([, error], index) => expected(sent[index], error)),
  )
  assert.doesNotMatch(JSON.stringify(sent), /jane\.doe|made-up-value/)
})

test('an error with nothing to hide is reported as it is', async () => {
  const message = 'connect ECONNREFUSED 127.0.0.1:6443'
  const sent = await sentFor(message)

  assert.deepEqual(sent, expected(sent, message))
})
