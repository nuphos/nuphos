// Error Tracking builds `$exception_list` from the error object itself, so its
// message, stack and cause must be redacted before they reach the SDK.
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { PostHog } from 'posthog-node'

import { config } from '@/config'
import { CodexTurnFailedError } from '@/lib/claude-code-preview/codex-turn-failure'
import { errorHandler } from '@/lib/errors'
import { capture, captureException } from '@/lib/posthog'

const sent: unknown[] = []
const apiKey = config.posthog.apiKey
const spy = spyOn(PostHog.prototype, 'captureException').mockImplementation((error) => {
  sent.push(error)
})

beforeAll(() => {
  config.posthog.apiKey = 'phc_test'
})

beforeEach(() => {
  sent.length = 0
})

afterAll(() => {
  config.posthog.apiKey = apiKey
  spy.mockRestore()
})

// Fake, deterministic keys built at runtime so no key-shaped literal sits in the source.
const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

function fakeKey(prefix: string, length: number, seed: number): string {
  const body = Array.from(
    { length },
    (_, i) => ALNUM[(i * 7 + seed * 13 + ((i * i) % 11)) % ALNUM.length],
  ).join('')

  return `${prefix}${body}`
}

const keys = {
  legacy: fakeKey('sk-', 48, 1),
  project: `${fakeKey('sk-proj-', 64, 2)}_${fakeKey('', 20, 3)}`,
  serviceAccount: fakeKey('sk-svcacct-', 64, 4),
}

function lastSent(): Error {
  expect(sent).toHaveLength(1)
  const [error] = sent

  expect(error).toBeInstanceOf(Error)

  return error as Error
}

/** Everything the SDK could turn into `$exception_list`, whatever was sent. */
function sentText(): string {
  expect(sent).toHaveLength(1)
  const [value] = sent

  if (value instanceof Error) return `${value.name}\n${value.message}\n${value.stack ?? ''}`

  return typeof value === 'string' ? value : JSON.stringify(value)
}

for (const [shape, key] of Object.entries(keys)) {
  test(`a ${shape} key in an error message reaches PostHog masked`, () => {
    captureException(new CodexTurnFailedError(`Missing environment variable: \`${key}\`.\n\n`), {
      source: 'agent.trigger.request',
    })

    const error = lastSent()

    expect(error.name).toBe('CodexTurnFailedError')
    expect(error.message).toStartWith('Missing environment variable: `[REDACTED:')
    expect(error.message).not.toContain(key)
    expect(error.stack ?? '').not.toContain(key)
    expect(error.stack ?? '').toContain('[REDACTED:')
  })
}

test('the cause chain is redacted too', () => {
  const root = new Error(`upstream said ${keys.legacy}`)
  const outer = new Error('request failed', { cause: new Error('wrapped', { cause: root }) })

  captureException(outer, { source: 'http.request' })

  const error = lastSent()
  const cause = error.cause as Error
  const rootCause = cause.cause as Error

  expect(error.message).toBe('request failed')
  expect(cause.message).toBe('wrapped')
  expect(rootCause.message).not.toContain(keys.legacy)
  expect(rootCause.stack ?? '').not.toContain(keys.legacy)
})

test('a non-Error value is described and redacted', () => {
  captureException(`plain rejection ${keys.serviceAccount}`, { source: 'http.request' })
  expect(sentText()).not.toContain(keys.serviceAccount)

  sent.length = 0
  captureException({ detail: `object rejection ${keys.project}` }, { source: 'http.request' })
  expect(sentText()).not.toContain(keys.project)
})

test('the original error is left untouched', () => {
  const original = new Error(`kept for the caller ${keys.legacy}`)

  captureException(original, { source: 'http.request' })
  expect(lastSent().message).not.toContain(keys.legacy)
  expect(original.message).toContain(keys.legacy)
})

test('ordinary messages keep their text and name', () => {
  captureException(new TypeError('socket hang up'), { source: 'http.request' })

  const error = lastSent()

  expect(error.name).toBe('TypeError')
  expect(error.message).toBe('socket hang up')
})

test('a cyclic cause chain reaches PostHog bounded', () => {
  const a = new Error(`a ${keys.legacy}`)
  const b = new Error('b', { cause: a })

  a.cause = b
  captureException(a, { source: 'http.request' })

  // Walk at most 50 links so an unbounded chain fails instead of hanging.
  const chain: Error[] = []

  for (let error: unknown = lastSent(); error instanceof Error && chain.length < 50;) {
    chain.push(error)
    error = error.cause
  }
  expect(chain).toHaveLength(6)
  for (const error of chain) expect(error.message).not.toContain(keys.legacy)
})

test('reports record the request path by the same rule as a trace', async () => {
  const events = spyOn(PostHog.prototype, 'capture').mockImplementation(() => null)
  const error = spyOn(console, 'error').mockImplementation(() => null)
  const app = new Hono()

  spy.mockClear()
  app.onError(errorHandler)
  app.delete('/push/devices/:token', (c) => {
    capture('device_removed', { context: c })
    throw new Error('boom')
  })

  try {
    await app.request('/push/devices/fakeValue0123456789', { method: 'DELETE' })

    expect(spy.mock.calls[0]?.[2]).toMatchObject({ path: '/push/devices/***' })
    expect(events.mock.calls[0]?.[0]).toMatchObject({ properties: { path: '/push/devices/***' } })
  } finally {
    events.mockRestore()
    error.mockRestore()
  }
})
