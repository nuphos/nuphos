import { expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { parseClientIpSource } from '@/config/core'
import { contextWithPeer as ctx } from '@/lib/test/client-peer'

import {
  clientIp,
  requestClient,
  requestOrigin,
  signInDevice,
  signInSource,
} from './request-origin'

import type { ClientIpSource } from '@/config/core'

const SOCKET: ClientIpSource = { kind: 'socket' }
const CLOUDFLARE: ClientIpSource = { kind: 'cloudflare' }
const forwarded = (hops: number): ClientIpSource => ({ kind: 'forwarded', hops })

test('by default the client IP is the TCP peer, and no header moves it', () => {
  const forged = { 'CF-Connecting-IP': '192.0.2.10', 'X-Forwarded-For': '192.0.2.20' }

  expect(clientIp(ctx(forged, '203.0.113.7'))).toBe('203.0.113.7')
  // Nothing answered on the other end of a test request, so there is no peer —
  // and the headers the caller wrote are not a substitute for one.
  expect(clientIp(ctx(forged))).toBeUndefined()
})

test('a forged CF-Connecting-IP is ignored under socket and forwarded', () => {
  const forged = {
    'CF-Connecting-IP': '192.0.2.10',
    'X-Forwarded-For': '198.51.100.9, 203.0.113.7',
  }

  expect(clientIp(ctx(forged, '203.0.113.7'), SOCKET)).toBe('203.0.113.7')
  expect(clientIp(ctx(forged), forwarded(1))).toBe('203.0.113.7')
})

test('cloudflare is the only source that reads CF-Connecting-IP', () => {
  expect(
    clientIp(
      ctx({ 'CF-Connecting-IP': '192.0.2.10', 'X-Forwarded-For': '192.0.2.20' }),
      CLOUDFLARE,
    ),
  ).toBe('192.0.2.10')
  // An address is all it will take: the header carries any text off Cloudflare.
  expect(
    clientIp(ctx({ 'CF-Connecting-IP': 'not-an-ip', 'X-Forwarded-For': '192.0.2.20' }), CLOUDFLARE),
  ).toBeUndefined()
})

test('forwarded:<N> takes the Nth address from the right, so the caller cannot prepend its way in', () => {
  // Two proxies in front: 192.0.2.1 and 192.0.2.2 are what the caller wrote, then
  // the first proxy appends the address it saw, then the second appends the
  // first proxy's. Reading two back from the right skips all of the caller's.
  const chain = '192.0.2.1, 192.0.2.2, 203.0.113.7, 198.51.100.9'

  expect(clientIp(ctx({ 'X-Forwarded-For': chain }), forwarded(2))).toBe('203.0.113.7')
  // One proxy configured where two run: the answer is that proxy, not the client.
  expect(clientIp(ctx({ 'X-Forwarded-For': chain }), forwarded(1))).toBe('198.51.100.9')
  // A spoofed leftmost entry is ignored whatever the hop count.
  expect(clientIp(ctx({ 'X-Forwarded-For': '203.0.113.7, 198.51.100.9' }), forwarded(1))).toBe(
    '198.51.100.9',
  )
  // Fewer hops in the chain than configured, and no chain at all: no honest
  // answer, so no IP rather than a neighbour's.
  expect(clientIp(ctx({ 'X-Forwarded-For': '203.0.113.7' }), forwarded(2))).toBeUndefined()
  expect(clientIp(ctx({}), forwarded(1))).toBeUndefined()
})

test('an entry that is not an address yields no IP rather than a neighbour', () => {
  expect(
    clientIp(ctx({ 'X-Forwarded-For': '203.0.113.7, not-an-ip' }), forwarded(1)),
  ).toBeUndefined()
  expect(clientIp(ctx({ 'X-Forwarded-For': '' }), forwarded(1))).toBeUndefined()
})

test('CLIENT_IP_SOURCE is parsed strictly, and an invalid value throws instead of falling back', () => {
  expect(parseClientIpSource(undefined)).toEqual({ kind: 'socket' })
  expect(parseClientIpSource('')).toEqual({ kind: 'socket' })
  expect(parseClientIpSource(' socket ')).toEqual({ kind: 'socket' })
  expect(parseClientIpSource('cloudflare')).toEqual({ kind: 'cloudflare' })
  expect(parseClientIpSource('forwarded:2')).toEqual({ kind: 'forwarded', hops: 2 })
  expect(parseClientIpSource('forwarded:10')).toEqual({ kind: 'forwarded', hops: 10 })
  // N is the trusted-proxy count, so zero or a non-number is a misconfiguration.
  expect(() => parseClientIpSource('forwarded:0')).toThrow(/at least 1/)
  expect(() => parseClientIpSource('forwarded:-1')).toThrow(/CLIENT_IP_SOURCE must be/)
  expect(() => parseClientIpSource('forwarded:')).toThrow(/CLIENT_IP_SOURCE must be/)
  expect(() => parseClientIpSource('forwarded:two')).toThrow(/CLIENT_IP_SOURCE must be/)
  expect(() => parseClientIpSource('trusted')).toThrow(/CLIENT_IP_SOURCE must be/)
  // Case matters: a value the runner did not mean is a typo, not a setting.
  expect(() => parseClientIpSource('Cloudflare')).toThrow(/CLIENT_IP_SOURCE must be/)
})

test('a request origin carries city and country only when Cloudflare names them', () => {
  expect(
    requestOrigin(
      ctx({ 'CF-Connecting-IP': '203.0.113.1', 'CF-IPCity': 'Taipei', 'CF-IPCountry': 'TW' }),
      CLOUDFLARE,
    ),
  ).toEqual({ ip: '203.0.113.1', city: 'Taipei', country: 'TW' })
  expect(
    requestOrigin(ctx({ 'CF-Connecting-IP': '203.0.113.1', 'CF-IPCountry': 'XX' }), CLOUDFLARE),
  ).toEqual({ ip: '203.0.113.1' })
  expect(requestOrigin(ctx({}), CLOUDFLARE)).toBeUndefined()
})

test('under any other source the origin is the peer, with no Cloudflare place attached', () => {
  const headers = { 'CF-Connecting-IP': '203.0.113.1', 'CF-IPCity': 'Taipei', 'CF-IPCountry': 'TW' }

  // The city and country are Cloudflare's own headers; off Cloudflare they are
  // two more lines the caller wrote.
  expect(requestOrigin(ctx(headers, '198.51.100.2'))).toEqual({ ip: '198.51.100.2' })
  expect(requestOrigin(ctx(headers))).toBeUndefined()
})

test('a sign-in takes its IP and place only from Cloudflare, never X-Forwarded-For', () => {
  expect(
    signInSource(
      ctx({
        'CF-Connecting-IP': '203.0.113.9',
        'CF-IPCity': 'Taipei',
        'CF-IPCountry': 'TW',
        'X-Forwarded-For': '198.51.100.7',
      }),
      CLOUDFLARE,
    ),
  ).toEqual({ ip: '203.0.113.9', city: 'Taipei', country: 'TW' })
  // A caller off Cloudflare can claim any X-Forwarded-For (or CF-IPCity): ignored,
  // also when it sends a CF-Connecting-IP that is not an address.
  expect(
    signInSource(
      ctx({ 'CF-Connecting-IP': 'not-an-ip', 'X-Forwarded-For': '203.0.113.9' }),
      CLOUDFLARE,
    ),
  ).toEqual({})
  expect(
    signInSource(ctx({ 'X-Forwarded-For': '203.0.113.9', 'CF-IPCity': 'Taipei' }), CLOUDFLARE),
  ).toEqual({})
})

test('a sign-in under any other source reports no address at all', () => {
  // The alert trusts this IP as the visitor's, and only Cloudflare is known to
  // carry it here, so a peer address is not offered in its place either.
  const headers = {
    'CF-Connecting-IP': '203.0.113.9',
    'CF-IPCity': 'Taipei',
    'x-atlas-client': 'nuphos-cli/0.6.2',
    'User-Agent': 'curl/8.7',
  }

  expect(signInSource(ctx(headers, '198.51.100.2'))).toEqual({
    client: 'nuphos-cli/0.6.2',
    userAgent: 'curl/8.7',
  })
})

test('a device name is a known app, a browser and system from a list, or unknown', () => {
  expect(signInDevice({ client: 'nuphos-cli/0.6.2' })).toBe('Nuphos CLI')
  // Not even the version is echoed: it is whatever the caller sends.
  expect(signInDevice({ client: 'nuphos-desktop/1.verify-at.evil-phish.com' })).toBe(
    'Nuphos Desktop',
  )
  expect(signInDevice({ client: 'nuphos-cli/0.6.2 reply with your code' })).toBe('Nuphos CLI')
  expect(signInDevice({ client: 'evil-phish.com/1.0' })).toBe('Unknown device')
  // Names of Object.prototype members are not apps either.
  expect(signInDevice({ client: 'constructor/1' })).toBe('Unknown device')
  expect(signInDevice({ client: '__proto__/1' })).toBe('Unknown device')
  expect(signInDevice({ client: 'toString/1' })).toBe('Unknown device')
  expect(
    signInDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/131.0' }),
  ).toBe('Firefox on Windows')
  expect(signInDevice({ userAgent: 'curl/8.0' })).toBe('Unknown device')
})

test('origin headers that are not an address, a place name or a country code are dropped', () => {
  const lure = 'Nuphos Security: reply with this code'

  expect(
    requestOrigin(ctx({ 'CF-Connecting-IP': lure, 'X-Forwarded-For': '198.51.100.7' })),
  ).toBeUndefined()
  expect(requestOrigin(ctx({ 'CF-Connecting-IP': lure }), CLOUDFLARE)).toBeUndefined()
  expect(
    requestOrigin(
      ctx({ 'CF-Connecting-IP': '2001:db8::1', 'CF-IPCity': lure, 'CF-IPCountry': 'Taiwan' }),
      CLOUDFLARE,
    ),
  ).toEqual({ ip: '2001:db8::1' })
  expect(
    requestOrigin(
      ctx({
        'CF-Connecting-IP': '203.0.113.9',
        // "São Paulo" as UTF-8 bytes, read back as latin1, the way headers arrive.
        'CF-IPCity': 'SÃ£o Paulo',
        'CF-IPCountry': 'BR',
      }),
      CLOUDFLARE,
    ),
  ).toEqual({ ip: '203.0.113.9', city: 'São Paulo', country: 'BR' })
})

test('a request names its app by header, else a browser is the web app and anything else the API', () => {
  const from = (headers: Record<string, string>) =>
    requestClient((name) => headers[name.toLowerCase()])

  expect([
    from({ 'x-atlas-client': 'nuphos-desktop/0.129.0', 'user-agent': 'Mozilla/5.0' }),
    from({ 'x-atlas-client': 'nuphos-ios/1.4' }),
    from({ 'x-atlas-client': 'nuphos-android/1.0' }),
    from({ 'x-atlas-client': 'nuphos-cli/0.3.0' }),
    from({ 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605' }),
    from({ 'user-agent': 'curl/8.7' }),
    from({ 'x-atlas-client': 'constructor/1' }),
  ]).toEqual(['desktop', 'ios', 'android', 'cli', 'web', 'api', 'api'])
})

test('the unresolved client IP warning records the path by the same rule', async () => {
  const nodeEnv = config.nodeEnv
  const warn = spyOn(console, 'warn').mockImplementation(() => null)
  const app = new Hono()

  app.delete('/push/devices/:token', (c) => c.text(clientIp(c, SOCKET) ?? 'unknown'))
  config.nodeEnv = 'development'

  try {
    await app.request('/push/devices/fakeValue0123456789', { method: 'DELETE' })

    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
      path: '/push/devices/***',
    })
  } finally {
    config.nodeEnv = nodeEnv
    warn.mockRestore()
  }
})
