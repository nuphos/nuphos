import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { useByosGcp } from '@/lib/test/doubles/byos-gcp'

import type { GcpProjectVariables } from '@/middleware/auth'

const TEAM_ID = '68b0f1f77bcf86cd79943901'
const SERVICE_ACCOUNT = 'nuphos@customer-project.iam.gserviceaccount.com'
const TOKEN_EXPIRY = Date.parse('2026-12-14T12:34:56.000Z')
const impersonations: unknown[][] = []

useByosGcp({
  impersonateSa: async (...args: unknown[]) => {
    impersonations.push(args)

    return {
      credentials: { expiry_date: TOKEN_EXPIRY },
      getAccessToken: async () => ({ token: 'fixture-token' }),
    }
  },
})

const { registerGcpCredentialRoutes } = await import('./credentials')
const app = new Hono<{ Variables: GcpProjectVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId', TEAM_ID)
  c.set('teamRole', 'EDITOR')
  c.set('projectId', 'customer-project')
  c.set('serviceAccountEmail', SERVICE_ACCOUNT)
  c.set('gcpBinding', {} as never)
  await next()
})
registerGcpCredentialRoutes(app)

test('hands out a freshly minted token and the time it expires', async () => {
  const response = await app.request('/credentials')
  const body = (await response.json()) as { accessToken: string; expiresAt: string }

  expect(response.status).toBe(200)
  expect(impersonations).toEqual([[SERVICE_ACCOUNT, TEAM_ID, { fresh: true }]])
  expect(body.accessToken).toBe('fixture-token')
  expect(body.expiresAt).toBe(new Date(TOKEN_EXPIRY).toISOString())
  expect(response.headers.get('X-Credentials-Expires-At')).toBe(body.expiresAt)
})
