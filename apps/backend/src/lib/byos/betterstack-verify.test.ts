import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import {
  listBetterStackMonitors,
  listBetterStackSources,
  verifyBetterStackTelemetryToken,
  verifyBetterStackUptimeToken,
} from './betterstack'

// More records than the pagination limit of 100 pages at one record per page.
const RECORDS = 120
const TOKEN = 'betterstack-test-token'

const requests: string[] = []
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
let standIn: ReturnType<typeof Bun.serve>

beforeAll(() => {
  standIn = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      if (req.headers.get('authorization') !== `Bearer ${TOKEN}`) {
        return Response.json({ errors: 'Invalid API token' }, { status: 401 })
      }

      const url = new URL(req.url)
      const page = Number(url.searchParams.get('page'))
      const perPage = Number(url.searchParams.get('per_page'))
      const start = (page - 1) * perPage
      const length = Math.max(0, Math.min(perPage, RECORDS - start))
      const data = Array.from({ length }, (_, i) => ({ id: String(start + i), attributes: {} }))

      return Response.json({ data })
    },
  })

  const realFetch = globalThis.fetch

  // Sends Better Stack traffic to the local stand-in and refuses anything else.
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(((input: string, init?: RequestInit) => {
    const url = new URL(input)

    if (!['uptime.betterstack.com', 'telemetry.betterstack.com'].includes(url.hostname)) {
      return Promise.reject(new Error(`Unexpected fetch in test: ${url.href}`))
    }
    requests.push(`${url.hostname}${url.pathname}${url.search}`)

    return realFetch(new URL(`${url.pathname}${url.search}`, standIn.url), init)
  }) as typeof fetch)
})

beforeEach(() => {
  requests.length = 0
})

afterAll(async () => {
  fetchSpy.mockRestore()
  await standIn.stop(true)
})

describe('Better Stack token verification', () => {
  test('reads only the first page of monitors', async () => {
    await verifyBetterStackUptimeToken({ uptimeApiToken: TOKEN })

    expect(requests).toEqual(['uptime.betterstack.com/api/v2/monitors?page=1&per_page=1'])
  })

  test('reads only the first page of sources', async () => {
    await verifyBetterStackTelemetryToken({ telemetryApiToken: TOKEN })

    expect(requests).toEqual(['telemetry.betterstack.com/api/v1/sources?page=1&per_page=1'])
  })

  test('still rejects a token the provider refuses', async () => {
    await expect(verifyBetterStackUptimeToken({ uptimeApiToken: 'wrong' })).rejects.toMatchObject({
      status: 401,
    })
    await expect(
      verifyBetterStackTelemetryToken({ telemetryApiToken: 'wrong' }),
    ).rejects.toMatchObject({
      status: 401,
    })
  })
})

describe('Better Stack listing', () => {
  test('keeps following pages', async () => {
    expect(await listBetterStackMonitors({ uptimeApiToken: TOKEN })).toHaveLength(RECORDS)
    expect(await listBetterStackSources({ telemetryApiToken: TOKEN })).toHaveLength(RECORDS)
    expect(requests).toHaveLength(6)
  })
})
