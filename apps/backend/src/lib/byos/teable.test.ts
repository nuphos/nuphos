import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { listTeableBases, resolveTeableBaseUrl, TeableApiError } from './teable'

const allowPrivateHosts = config.byos.outbound.allowPrivateHosts

let seen: { method: string; authorization: string | null } | undefined
let server: ReturnType<typeof Bun.serve>
let base: string

beforeAll(() => {
  // The stub Teable listens on loopback, which the outbound guard refuses by default.
  config.byos.outbound.allowPrivateHosts = true
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url)

      seen = { method: req.method, authorization: req.headers.get('authorization') }
      if (pathname === '/ok/base/access/all') {
        return Response.json([{ id: 'bse1', name: 'CRM', spaceId: 'spc1', extra: 'dropped' }])
      }
      if (pathname === '/null/base/access/all') return Response.json(null)
      if (pathname === '/redirect/base/access/all') {
        return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1:1/x' } })
      }

      return new Response('secret upstream detail teable_acc_123', { status: 401 })
    },
  })
  base = `http://127.0.0.1:${String(server.port)}`
})

afterAll(() => {
  void server.stop(true)
  config.byos.outbound.allowPrivateHosts = allowPrivateHosts
})

const creds = (prefix: string) => ({ baseUrl: `${base}/${prefix}`, token: 'teable_acc_123' })

describe('resolveTeableBaseUrl', () => {
  test('defaults to Teable Cloud when blank', () => {
    expect(resolveTeableBaseUrl(undefined)).toBe('https://app.teable.ai/api')
    expect(resolveTeableBaseUrl('  ')).toBe('https://app.teable.ai/api')
  })

  test('trims a trailing slash on a self-hosted URL', () => {
    expect(resolveTeableBaseUrl('https://crm.example.com/api/')).toBe('https://crm.example.com/api')
  })

  test('rejects non-http(s) URLs and embedded credentials', () => {
    expect(() => resolveTeableBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => resolveTeableBaseUrl('not a url')).toThrow()
    expect(() => resolveTeableBaseUrl('https://user:pw@crm.example.com/api')).toThrow()
  })

  test('rejects private and metadata hosts', () => {
    config.byos.outbound.allowPrivateHosts = false
    try {
      expect(() => resolveTeableBaseUrl('http://169.254.169.254/latest')).toThrow()
      expect(() => resolveTeableBaseUrl('http://localhost:3000/api')).toThrow()
      expect(() => resolveTeableBaseUrl('http://10.0.0.5/api')).toThrow()
    } finally {
      config.byos.outbound.allowPrivateHosts = true
    }
  })
})

describe('listTeableBases', () => {
  test('calls GET /base/access/all with a Bearer token and keeps id, name, spaceId', async () => {
    const bases = await listTeableBases(creds('ok'))

    expect(seen?.method).toBe('GET')
    expect(seen?.authorization).toBe('Bearer teable_acc_123')
    expect(bases).toEqual([{ id: 'bse1', name: 'CRM', spaceId: 'spc1' }])
  })

  test('treats a null body as no bases', async () => {
    expect(await listTeableBases(creds('null'))).toEqual([])
  })

  test('surfaces the status without reflecting the upstream body', async () => {
    const err = await listTeableBases(creds('denied')).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(TeableApiError)
    expect((err as TeableApiError).status).toBe(401)
    expect((err as TeableApiError).message).not.toContain('secret upstream detail')
  })

  test('does not follow a redirect', async () => {
    const err = await listTeableBases(creds('redirect')).catch((e: unknown) => e)

    expect((err as TeableApiError).status).toBe(302)
  })
})
