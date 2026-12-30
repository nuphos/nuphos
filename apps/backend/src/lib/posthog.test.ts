// Error Tracking builds `$exception_list` from the error object itself, so only
// its type and stack frames may reach the SDK.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { PostHog } from 'posthog-node'

import { config } from '@/config'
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

const sentBody = async (body: unknown): Promise<string> =>
  typeof body === 'string' ? body : gunzipSync(await (body as Blob).arrayBuffer()).toString('utf8')

// Made-up content of the kind a server error quotes.
const QUOTED =
  'Command failed: deploy --dir /home/fake-user/fake-project on fake-host.example.test\n' +
  '    at fake-host.example.test said {"message":"fake upstream body"}'

/** Everything the SDK could turn into `$exception_list`, down the cause chain. */
function sentText(): string {
  expect(sent).toHaveLength(1)
  const parts: string[] = []

  for (let error: unknown = sent[0]; error instanceof Error && parts.length < 50;) {
    parts.push(`${error.name}\n${error.message}\n${error.stack ?? ''}`)
    error = error.cause
  }

  return parts.join('\n')
}

test('an error reaches PostHog with its type and frames, not what it quotes', () => {
  const original = new TypeError(QUOTED, { cause: new RangeError(QUOTED) })

  captureException(original, { source: 'http.request' })

  expect(sentText()).not.toContain('fake')
  expect(sentText()).toContain('TypeError\nMessage not reported\n')
  expect(sentText()).toContain('RangeError\nMessage not reported\n')
  expect(sentText()).toMatch(/\n {4}at .*\.ts:\d+:\d+/)
  expect(original.message).toBe(QUOTED)
})

test('a thrown value that is not an error sends none of it', () => {
  captureException({ body: QUOTED }, { source: 'http.request' })
  expect(sentText()).toContain('Non-Error value thrown')
  expect(sentText()).not.toContain('fake')
})

test('a server error sends no message in its properties either', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => null)
  const app = new Hono()

  spy.mockClear()
  app.onError(errorHandler)
  app.get('/', () => {
    throw new Error(QUOTED, { cause: new Error(QUOTED) })
  })

  try {
    await app.request('/')

    expect(spy.mock.calls[0]?.[2]).toMatchObject({ source: 'http.request', status: 500 })
    expect(JSON.stringify(spy.mock.calls[0]?.[2])).not.toContain('fake')
  } finally {
    log.mockRestore()
  }
})

test('a cyclic cause chain reaches PostHog bounded', () => {
  const a = new Error('a')

  a.cause = new Error('b', { cause: a })
  captureException(a, { source: 'http.request' })

  // Walk at most 50 links so an unbounded chain fails instead of hanging.
  const chain: Error[] = []

  for (let error: unknown = sent[0]; error instanceof Error && chain.length < 50;) {
    chain.push(error)
    error = error.cause
  }
  expect(chain).toHaveLength(6)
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

test('a message changed after the stack was read sends no line of the old one', () => {
  const error = new Error('first\n    at fake-secret (/fake/file.js:1:2)')

  expect(error.stack).toContain('fake-secret')
  error.message = 'changed'
  captureException(error, { source: 'http.request' })

  expect(sentText()).not.toContain('fake')
})

test('a stack that is not a string does not stop the report', () => {
  const error = new Error('boom')

  Object.assign(error, { stack: 42 })
  captureException(error, { source: 'http.request' })

  expect(sentText()).toContain('Error\nMessage not reported')
})

test('the lines around a frame are not read into the report', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'frames-'))
  const file = join(folder, 'thrown.js')

  writeFileSync(file, 'const note = "fake-source-line"\n')
  const bodies: Promise<string>[] = []
  const request = spyOn(globalThis, 'fetch').mockImplementation((async (
    _url: unknown,
    init?: RequestInit,
  ) => {
    bodies.push(sentBody(init?.body))

    return new Response('{}')
  }) as typeof fetch)

  spy.mockRestore()

  try {
    const error = new Error('boom')

    error.stack = `Error: boom\n    at run (${file}:1:1)`
    captureException(error, { source: 'http.request' })
    let body = ''

    // Other events can be sent first.
    while (!body.includes('$exception_list')) {
      await Bun.sleep(20)
      body = (await Promise.all(bodies)).join('')
    }

    expect(body).not.toMatch(/context_line|fake-source-line/)
  } finally {
    rmSync(folder, { recursive: true })
    request.mockRestore()
  }
})
