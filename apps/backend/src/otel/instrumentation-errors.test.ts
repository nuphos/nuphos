import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import * as api from '@/otel/api'
import { otelHono } from '@/otel/hono'
import { instrumentGlobalFetch } from '@/otel/instrumentation/fetch'
import { instrumentMongoClient } from '@/otel/instrumentation/mongo'
import { instrumentRedis } from '@/otel/instrumentation/redis'

// Fictional values.
const HOME = '/home/ada/project/a.ts'
const EMAIL = 'ada+work@example.co.uk'
const KEY = ['ghp', 'Zq7rT2mK9wX4pL8vB3nDZq7rT2mK9wX4pL8v'].join('_')
const message = `request failed for ${EMAIL} with ${KEY} at ${HOME}`

const written: unknown[] = []
let ended = 0
const span = {
  recordException: (error: Error & { code?: string }) =>
    written.push([error.name, error.message, error.stack, error.code]),
  setStatus: (status: unknown) => written.push(status),
  setAttribute: () => span,
  updateName: () => span,
  end: () => {
    ended += 1
  },
  spanContext: () => ({ traceId: '0'.repeat(32), spanId: '0'.repeat(16), traceFlags: 0 }),
}

const original = { enabled: config.otel.enabled, traces: config.otel.traces.enabled }
const tracer = spyOn(api, 'getTracer').mockReturnValue({ startSpan: () => span } as never)

beforeAll(() => {
  Object.assign(config.otel, { enabled: true })
  Object.assign(config.otel.traces, { enabled: true })
})

afterAll(() => {
  Object.assign(config.otel, { enabled: original.enabled })
  Object.assign(config.otel.traces, { enabled: original.traces })
  tracer.mockRestore()
})

/** Runs a failing call and returns what its caller was given. */
async function caught(run: () => unknown): Promise<unknown> {
  written.length = 0
  ended = 0

  return Promise.resolve()
    .then(run)
    .then(
      () => undefined,
      (error: unknown) => error,
    )
}

function redisFailure(error = new Error(message)) {
  const client = { options: { db: 0 }, sendCommand: () => Promise.reject(error) }

  instrumentRedis(client as never)

  return client.sendCommand.call(client, ...([{ name: 'get', args: [] }] as unknown as []))
}

function mongoFailure(error = new Error(message)) {
  const handlers: Record<string, (event: unknown) => void> = {}

  instrumentMongoClient({
    on: (name: string, handler: (event: unknown) => void) => {
      handlers[name] = handler
    },
  } as never)
  handlers.commandStarted?.({ requestId: 1, commandName: 'find', databaseName: 'x', command: {} })
  handlers.commandFailed?.({ requestId: 1, commandName: 'find', failure: error })
}

// Fetch can be instrumented only once, so one instrumented copy rejects with whatever is set here.
let fetchError: Error
let failingFetch: typeof fetch | undefined

async function fetchFailure(error = new Error(message)) {
  fetchError = error
  if (!failingFetch) {
    const real = globalThis.fetch

    globalThis.fetch = (() => Promise.reject(fetchError)) as unknown as typeof fetch
    instrumentGlobalFetch()
    failingFetch = globalThis.fetch
    globalThis.fetch = real
  }
  await failingFetch('https://api.example.com/')
}

function requestFailure() {
  const app = new Hono()

  app.use(otelHono())
  app.get('/', () => {
    // Hono handles a thrown Error itself; anything else reaches the middleware.
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw message
  })

  return app.request('/')
}

describe('text an instrumentation span records for a failure', () => {
  test.each([
    ['a cache command', redisFailure],
    ['a database command', mongoFailure],
    ['an outgoing request', fetchFailure],
    ['an incoming request', requestFailure],
  ])('has no home directory, address or key from %s', async (_kind, run) => {
    await caught(() => run())
    const text = JSON.stringify(written)

    expect(text).toContain('request failed for [email] with [REDACTED')
    expect(text).not.toContain(EMAIL)
    expect(text).not.toContain(KEY)
    expect(text).not.toContain('/home/ada/')
  })

  test.each([
    ['a cache command', redisFailure, true],
    ['a database command', mongoFailure, false],
    ['an outgoing request', fetchFailure, true],
  ])('still ends the span of %s whose error has no message', async (_kind, run, rethrows) => {
    const error = Object.assign(new Error('closed'), { message: undefined as unknown as string })

    expect(await caught(() => run(error))).toBe(rethrows ? error : undefined)
    expect(ended).toBe(1)
  })

  test.each([
    ['a cache command', redisFailure],
    ['a database command', mongoFailure],
    ['an outgoing request', fetchFailure],
  ])('keeps the error code of %s', async (_kind, run) => {
    await caught(() => run(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })))

    expect(JSON.stringify(written)).toContain('"ECONNREFUSED"')
  })
})
