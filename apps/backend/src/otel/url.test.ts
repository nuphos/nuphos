import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import * as api from '@/otel/api'
import { otelHono } from '@/otel/hono'
import { instrumentGlobalFetch } from '@/otel/instrumentation/fetch'

// Fictional values.
const VALUE = 'fakeValue0123456789'

/** Every span name and attribute the code under test recorded. */
const written: unknown[] = []
const span = {
  recordException: () => {},
  setStatus: () => span,
  setAttribute: (key: string, value: unknown) => {
    written.push([key, value])

    return span
  },
  updateName: (name: string) => {
    written.push(name)

    return span
  },
  end: () => {},
  spanContext: () => ({ traceId: '0'.repeat(32), spanId: '0'.repeat(16), traceFlags: 0 }),
}

const original = { enabled: config.otel.enabled, traces: config.otel.traces.enabled }
const tracer = spyOn(api, 'getTracer').mockReturnValue({
  startSpan: (name: string, options?: { attributes?: unknown }) => {
    written.push(name, options?.attributes)

    return span
  },
} as never)
const realFetch = globalThis.fetch
let outbound: typeof fetch

beforeAll(() => {
  Object.assign(config.otel, { enabled: true })
  Object.assign(config.otel.traces, { enabled: true })
  globalThis.fetch = (() => Promise.resolve(new Response('ok'))) as unknown as typeof fetch
  instrumentGlobalFetch()
  outbound = globalThis.fetch
  globalThis.fetch = realFetch
})

afterAll(() => {
  Object.assign(config.otel, { enabled: original.enabled })
  Object.assign(config.otel.traces, { enabled: original.traces })
  tracer.mockRestore()
})

async function outboundSpan(url: string): Promise<string> {
  written.length = 0
  await outbound(url)

  return JSON.stringify(written)
}

async function inboundSpan(path: string): Promise<string> {
  written.length = 0
  const app = new Hono()

  app.use('*', otelHono())
  app.all('*', (c) => c.text('ok'))
  await app.request(`http://api.example.test${path}`)

  return JSON.stringify(written)
}

describe('URL rule for traces', () => {
  test.each([
    ['https://hooks.slack.com/services/T000/B000/', ''],
    ['https://hooks.slack.com/actions/T000/1234/', ''],
    ['https://discord.com/api/webhooks/1234567890/', ''],
    ['https://discord.com/api/v10/interactions/1234567890/', '/callback'],
    ['https://api.telegram.org/bot12345:', '/sendMessage'],
    ['https://open.larksuite.com/open-apis/bot/v2/hook/', ''],
    ['https://id.example.test/token?client_secret=', ''],
    ['https://files.example.test/a?X-Amz-Signature=', ''],
    ['https://files.example.test/a?sig=', ''],
    ['https://id.example.test/callback?code=', ''],
    ['https://user:', '@api.example.test/a'],
  ])('records outbound %s…%s without the value', async (before, after) => {
    const recorded = await outboundSpan(`${before}${VALUE}${after}`)

    expect(recorded).toContain('url.full')
    expect(recorded).not.toContain(VALUE)
  })

  test.each([
    ['/push/devices/', ''],
    ['/push/live-activities/', ''],
    ['/callback?client_secret=', ''],
    ['/callback?code=', ''],
  ])('records inbound %s…%s without the value', async (before, after) => {
    const recorded = await inboundSpan(`${before}${VALUE}${after}`)

    expect(recorded).toContain('url.path')
    expect(recorded).not.toContain(VALUE)
  })

  test('keeps what tells one request from another', async () => {
    const recorded = await outboundSpan(
      'https://api.example.test/teams/6a0000000000000000000001/channels/42/messages?limit=20',
    )

    expect(recorded).toContain(
      'https://api.example.test/teams/6a0000000000000000000001/channels/42/messages?limit=20',
    )
  })
})
