import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { usePosthog } from '@/lib/test/doubles/posthog'

import { captureHumanInteraction } from './human-interaction'

import type { AuthVariables } from '@/middleware/auth'

let captured: Record<string, unknown>[] = []
let identified: { distinctId: string; properties?: Record<string, unknown> }[] = []

usePosthog({
  capture: (_event, options) => {
    captured.push(options?.properties ?? {})
  },
  identify: (distinctId, properties) => {
    identified.push({ distinctId, properties })
  },
})

beforeEach(() => {
  identified = []
  captured = []
})

// The identify dedupe set is process-global, so each test uses its own userId.
function buildApp(userId: string) {
  const app = new Hono<{ Variables: AuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('userId', userId)
    c.set('userEmail', `${userId}@example.com`)
    c.set('userName', userId)
    await next()
  })
  app.get('/read', (c) => c.json({ ok: true }))
  app.post('/act', (c) => {
    captureHumanInteraction(c, 'chat', 'team-a')

    return c.json({ ok: true })
  })

  return app
}

describe('identifying a person', () => {
  test('a request that is not a human action identifies nobody', async () => {
    await buildApp('user-read').request('/read')

    expect(identified).toEqual([])
  })

  test('a human action identifies the person once per process', async () => {
    const app = buildApp('user-act')

    await app.request('/act', { method: 'POST' })
    await app.request('/act', { method: 'POST' })

    expect(identified).toEqual([
      { distinctId: 'user-act', properties: { email: 'user-act@example.com', name: 'user-act' } },
    ])
  })
})

describe('the country of a human action', () => {
  const headers = { 'CF-Connecting-IP': '203.0.113.7', 'CF-IPCountry': 'TW' }

  test.each([
    ['cloudflare', 'TW'],
    ['socket', undefined],
  ] as const)('behind a %s client IP source is %p', async (kind, country) => {
    const source = config.clientIpSource

    config.clientIpSource = { kind }
    try {
      await buildApp(`user-${kind}`).request('/act', { method: 'POST', headers })
    } finally {
      config.clientIpSource = source
    }

    expect(captured[0]?.$geoip_country_code).toBe(country)
  })
})
