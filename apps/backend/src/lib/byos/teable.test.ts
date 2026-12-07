import { afterEach, describe, expect, test } from 'bun:test'

import { listTeableBases, resolveTeableBaseUrl, TeableApiError } from './teable'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function stubFetch(status: number, body: string, capture?: (req: Request) => void) {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    capture?.(new Request(input as string, init))

    return new Response(body, {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
}

const CREDS = { baseUrl: 'https://app.teable.ai/api', token: 'teable_acc_123' }

describe('resolveTeableBaseUrl', () => {
  test('defaults to Teable Cloud when blank', () => {
    expect(resolveTeableBaseUrl(undefined)).toBe('https://app.teable.ai/api')
    expect(resolveTeableBaseUrl('  ')).toBe('https://app.teable.ai/api')
  })

  test('trims a trailing slash on a self-hosted URL', () => {
    expect(resolveTeableBaseUrl('https://crm.example.com/api/')).toBe('https://crm.example.com/api')
  })

  test('rejects non-http(s) URLs', () => {
    expect(() => resolveTeableBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => resolveTeableBaseUrl('not a url')).toThrow()
  })
})

describe('listTeableBases', () => {
  test('calls GET /base/access/all with a Bearer token', async () => {
    let seen: Request | undefined

    stubFetch(200, '[]', (req) => {
      seen = req
    })

    await listTeableBases(CREDS)

    expect(seen?.method).toBe('GET')
    expect(seen?.url).toBe('https://app.teable.ai/api/base/access/all')
    expect(seen?.headers.get('authorization')).toBe('Bearer teable_acc_123')
  })

  test('uses the self-hosted base URL', async () => {
    let seen: Request | undefined

    stubFetch(200, '[]', (req) => {
      seen = req
    })

    await listTeableBases({ ...CREDS, baseUrl: 'https://crm.example.com/api' })

    expect(seen?.url).toBe('https://crm.example.com/api/base/access/all')
  })

  test('keeps only id, name and spaceId', async () => {
    stubFetch(
      200,
      JSON.stringify([{ id: 'bseA', name: 'CRM', spaceId: 'spcA', role: 'owner', icon: 'x' }]),
    )

    expect(await listTeableBases(CREDS)).toEqual([{ id: 'bseA', name: 'CRM', spaceId: 'spcA' }])
  })

  test('surfaces the status on 401 so the bind route can map it', async () => {
    stubFetch(401, '{"message":"Unauthorized"}')

    const err = (await listTeableBases(CREDS).catch((e: unknown) => e)) as TeableApiError

    expect(err).toBeInstanceOf(TeableApiError)
    expect(err.status).toBe(401)
    expect(err.message).toBe('Teable API error: Unauthorized')
  })

  test('truncates a long non-JSON error body', async () => {
    stubFetch(500, 'x'.repeat(2000))

    const err = (await listTeableBases(CREDS).catch((e: unknown) => e)) as TeableApiError

    expect(err.status).toBe(500)
    expect(err.message.length).toBeLessThan(400)
  })
})
