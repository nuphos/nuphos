// A stream error reaches PostHog and the backend through traceStream. The
// PostHog client and the signed-in account are fake; the capture path, the request
// and the error text are real. Every name, path and id is invented.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, mock, test } from 'node:test'

import type { AddressInfo } from 'node:net'

type Props = Record<string, unknown>

const captured: { event: string; properties?: Props }[] = []
let received: (body: { detail: Props }) => void = () => {}

const server = createServer((req, res) => {
  let body = ''

  req.on('data', (chunk: Buffer) => {
    body += chunk.toString()
  })
  req.on('end', () => {
    res.end('{}')
    received(JSON.parse(body) as { detail: Props })
  })
}).listen(0, '127.0.0.1')

await new Promise((resolve) => server.once('listening', resolve))
after(() => server.close())
const api = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`

mock.module('posthog-node', {
  namedExports: {
    PostHog: class {
      capture(message: { event: string; properties?: Props }): void {
        captured.push(message)
      }
    },
  },
})
mock.module('./http.ts', {
  namedExports: {
    agentAccount: () =>
      Promise.resolve({ api, token: 'fake', signal: new AbortController().signal }),
  },
})
process.env.POSTHOG_KEY = 'phc_test'

const { initMainAnalytics, setMainAnalyticsEnabled } = await import('../analytics.ts')
const { traceStream } = await import('./chat-shared.ts')
const { formatAgentSseError } = await import('./stream-errors.ts')

setMainAnalyticsEnabled(true)
initMainAnalytics('0.0.0')

const ids = { streamId: 'stream-1', sessionId: 'session-1' }

/** What each destination got for one reconnect. */
async function reconnect(properties: Props): Promise<{ posthog: Props; backend: Props }> {
  const beacon = new Promise<{ detail: Props }>((resolve) => {
    received = resolve
  })

  traceStream('reconnect', ids, properties, 'warn')
  const { detail } = await beacon

  return { posthog: captured.at(-1)?.properties ?? {}, backend: detail }
}

function sseError(errorText: string, details?: unknown): string {
  return formatAgentSseError(
    { errorText, details },
    { phase: 'sse_error', ...ids, resumeFrom: 7, reconnectAttempts: 1 },
  )
}

async function assertRedacted(error: string): Promise<string> {
  const { posthog, backend } = await reconnect({ attempt: 1, error, resume_from: 7 })

  for (const [name, sent] of Object.entries({ posthog, backend })) {
    assert.doesNotMatch(String(sent.error), /jane|nancy|example\.com/i, `${name} got raw text`)
  }
  assert.equal(posthog.error, undefined)
  assert.equal(posthog.error_type, 'string')

  return String(backend.error)
}

test('a stream error reaches the backend without a home path or email', async () => {
  const error = await assertRedacted(
    sseError('cannot read /Users/jane.doe/acme/plan.txt for jane.doe@example.com'),
  )

  assert.match(error, /cannot read \[redacted_path\] for \[redacted_email\]/)
  // The diagnostic tail is what the breadcrumb is read for.
  assert.match(error, /context=phase=sse_error .*resumeFrom=7 reconnectAttempts=1/)
})

test('JSON escapes in the details do not hide a path', async () => {
  const details = {
    newline: 'failed:\n/Users/jane.doe/acme/plan.txt',
    windows: String.raw`cannot read C:\Users\nancy.roe\acme\plan.txt now`,
    after_newline: 'failed:\nC:\\Users\\nancy.roe\\acme\\plan.txt',
    nested: JSON.stringify({ message: 'failed:\n/home/jane.doe/plan.txt' }),
  }

  for (const [key, value] of Object.entries(details)) {
    const error = await assertRedacted(sseError('tool failed', { [key]: value }))

    assert.match(error, /\[redacted_path\]/, key)
  }
})

test('a plain Windows path is redacted whole', async () => {
  await assertRedacted(sseError(String.raw`cannot read C:\Users\nancy.roe\new\plan.txt`))
})

test('PostHog gets the type of a thrown error and none of its message', async () => {
  const message = 'fake-pod is unreachable on fake-host.example.test'
  const { posthog, backend } = await reconnect({ attempt: 1, error: new TypeError(message) })

  assert.equal(posthog.error_type, 'TypeError')
  assert.doesNotMatch(JSON.stringify(posthog), /fake-/)
  assert.equal(backend.error, message)
})

test('fields other than the error text are sent as they are', async () => {
  const properties = {
    attempt: 2,
    code: 'provider_error',
    request_id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    resume_from: 7,
  }
  const { posthog, backend } = await reconnect(properties)

  assert.deepEqual(backend, properties)
  for (const [key, value] of Object.entries(properties)) assert.equal(posthog[key], value)
})
