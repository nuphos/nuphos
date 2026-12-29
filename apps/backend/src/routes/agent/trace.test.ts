// Agent lifecycle events go to logs and trace spans only. They are not product
// usage, so they must not reach PostHog, from the server or from a client breadcrumb.
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { PostHog } from 'posthog-node'

import { config } from '@/config'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'

useAuthMiddleware({
  requireAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  },
})

const { traceAgentChatError, traceAgentChatEvent } = await import('./trace')
const spans = await import('@/lib/agent/tracing/spans')

await import('./routes-chat')
const { agent } = await import('./router')

import type { EventMessage } from 'posthog-node'

const sent: EventMessage[] = []
const apiKey = config.posthog.apiKey
const capture = spyOn(PostHog.prototype, 'capture').mockImplementation((message) => {
  sent.push(message)
})

beforeAll(() => {
  config.posthog.apiKey = 'phc_test'
})

beforeEach(() => {
  sent.length = 0
})

afterAll(() => {
  config.posthog.apiKey = apiKey
  capture.mockRestore()
})

const trace = {
  requestId: 'r1',
  userId: 'u1',
  sessionId: 's1',
  teamId: 't1',
  streamId: 'st1',
  route: '/agent/chat',
  method: 'POST',
}

test('agent lifecycle events and errors send nothing to PostHog', () => {
  traceAgentChatEvent('info', 'agent.chat.run.finished', trace, { outcome: 'ok' }, { ms: 12 })
  traceAgentChatError('agent.chat.run.error', new Error('boom'), trace)

  expect(sent).toEqual([])
})

// Installed clients keep sending this body, so the response they get must not change.
test.each([undefined, 'info', 'warn'])(
  'a full client report at level %p succeeds',
  async (level) => {
    const app = new Hono().route('/agent', agent)
    const response = await app.request('/agent/chat/st1/report-failure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 's1',
        phase: 'auto_resume_exhausted',
        message: 'The connection was lost.',
        level,
        pausedReason: 'model-silence',
        autoResumeAttempts: 3,
        turnContinuations: 1,
        detail: { reason: 'model-silence', stallTimeoutMs: 90_000, toolName: null },
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  },
)

test('a client breadcrumb sends nothing to PostHog', async () => {
  const app = new Hono().route('/agent', agent)
  const response = await app.request('/agent/chat/st1/report-failure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 's1', phase: 'first_byte_timeout', level: 'info' }),
  })

  expect(response.status).toBeLessThan(300)
  expect(sent).toEqual([])
})

test('a client breadcrumb phase that is not a plain word does not name a span', async () => {
  const app = new Hono().route('/agent', agent)
  const started = spyOn(spans, 'startTraceSpan')

  try {
    for (const phase of ['first_byte_timeout', 'ada@example.com']) {
      await app.request('/agent/chat/st1/report-failure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 's1', phase, level: 'info' }),
      })
    }

    expect(started.mock.calls.map(([span]) => span.name)).toEqual([
      'agent.chat.client.first_byte_timeout',
      'agent.chat.client.client_failure',
    ])
  } finally {
    started.mockRestore()
  }
})
