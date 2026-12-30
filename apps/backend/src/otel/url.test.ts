import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import * as api from '@/otel/api'
import { otelHono } from '@/otel/hono'
import { instrumentGlobalFetch } from '@/otel/instrumentation/fetch'
import { traceQuery } from '@/otel/url'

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
    ['https://id.example.test/callback?state=', ''],
    ['https://id.example.test/connect?ticket=', ''],
    ['https://id.example.test/auth/social/login?handle=', ''],
    ['https://id.example.test/device?userCode=', ''],
    ['https://id.example.test/device?user_code=', ''],
    ['https://API.TELEGRAM.ORG/bot12345%3A', '/sendMessage'],
    ['https://discord.com/API/WEBHOOKS/1234567890/', ''],
    ['https://files.slack.com/upload/v1/', ''],
    [
      'https://proxy.example.test/a?url=https%3A%2F%2Fhooks.slack.com%2Fservices%2FT000%2FB000%2F',
      '',
    ],
    ['https://proxy.example.test/a?next=https%3A%2F%2Fid.example.test%2Fc%3Fcode%3D', ''],
    ['https://proxy.example.test/a?next=https%3A%2F%2Fuser%3A', '%40api.example.test%2F'],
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
    ['/callback?state=', ''],
    ['/auth/social/google/start?handle=', ''],
    ['/teams/1/linear-workspaces/start-oauth/', ''],
    ['/teams/1/connector-oauth/', '/complete'],
    ['/cloudflare-app/result/', ''],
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

  test('leaves a URL in a parameter as written when it carries nothing', async () => {
    const url = 'https://api.example.test/a?next=https%3A%2F%2Fid.example.test%2Fdocs'

    expect(await outboundSpan(url)).toContain(url)
  })

  test('follows a URL in a parameter one level only', async () => {
    const chain = 'http://x.test?a='.repeat(2000)
    const recorded = await outboundSpan(
      `https://api.example.test/a?a=${chain}http://x.test?token=${VALUE}`,
    )

    expect(recorded).toContain('"url.full":"https://api.example.test/a?a=***"')
  })
})

describe('a value carried by a parameter', () => {
  const recorded = (next: string) =>
    decodeURIComponent(
      traceQuery(new URL(`https://api.example.test/a?next=${encodeURIComponent(next)}`)) ?? '',
    )

  test.each([
    '/cb?token=VALUE',
    '//evil.example.test/cb?token=VALUE',
    'nuphos://cb?code=VALUE',
    'wss://h.example.test/s?token=VALUE',
    'https%3A%2F%2Fh.example.test%2F%3Ftoken%3DVALUE',
    ' https://h.example.test/?token=VALUE',
    'https://h.example.test/cb#access_token=VALUE',
    '{"u":"x","client_secret":"VALUE"}',
    '/push/devices/VALUE',
    '//hooks.slack.com/services/T000/B000/VALUE',
  ])('is hidden whole when it holds a secret: %s', (next) => {
    expect(recorded(next)).toBe('next=***')
  })

  test.each([
    'https://h.example.test/cb#VALUE',
    'https://h.example.test/?user[password]=VALUE',
    'https://h.example.test/?token.0=VALUE',
    'https://h.example.test/?u=https://i.example.test/VALUE',
    'https://user:VALUE%2Fx@h.example.test/',
    'https://h.example.test/a%23/bot123:VALUE',
  ])('keeps none of: %s', (next) => {
    expect(recorded(next.replace('VALUE', VALUE))).not.toContain(VALUE)
  })

  test.each([
    '/docs/a?page=2',
    'nuphos://open?tab=chat',
    '{"page":2}',
    '12:30',
    '100%',
    'is:issue state:open',
    'is:pr #123',
    'key:asc',
  ])('stays as written otherwise: %s', (next) => {
    expect(traceQuery(new URL(`https://a.example.test/?next=${encodeURIComponent(next)}`))).toBe(
      `next=${encodeURIComponent(next)}`,
    )
  })
})
