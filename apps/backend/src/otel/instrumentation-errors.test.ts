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
const span = {
  recordException: (error: Error | string) =>
    written.push(typeof error === 'string' ? error : [error.name, error.message, error.stack]),
  setStatus: (status: unknown) => written.push(status),
  setAttribute: () => span,
  updateName: () => span,
  end: () => {},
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

async function traced(run: () => unknown): Promise<string> {
  written.length = 0
  await Promise.resolve()
    .then(run)
    .catch(() => {})

  return JSON.stringify(written)
}

function redisFailure() {
  const client = { options: { db: 0 }, sendCommand: () => Promise.reject(new Error(message)) }

  instrumentRedis(client as never)

  return client.sendCommand.call(client, ...([{ name: 'get', args: [] }] as unknown as []))
}

function mongoFailure() {
  const handlers: Record<string, (event: unknown) => void> = {}

  instrumentMongoClient({
    on: (name: string, handler: (event: unknown) => void) => {
      handlers[name] = handler
    },
  } as never)
  handlers.commandStarted?.({ requestId: 1, commandName: 'find', databaseName: 'x', command: {} })
  handlers.commandFailed?.({ requestId: 1, commandName: 'find', failure: new Error(message) })
}

async function fetchFailure() {
  const real = globalThis.fetch

  globalThis.fetch = (() => Promise.reject(new Error(message))) as unknown as typeof fetch
  try {
    instrumentGlobalFetch()
    await globalThis.fetch('https://api.example.com/')
  } finally {
    globalThis.fetch = real
  }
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
    const text = await traced(run)

    expect(text).toContain('request failed for [email] with [REDACTED')
    expect(text).not.toContain(EMAIL)
    expect(text).not.toContain(KEY)
    expect(text).not.toContain('/home/ada/')
  })
})
