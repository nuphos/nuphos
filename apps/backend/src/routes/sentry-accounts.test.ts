import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { useModels } from '@/lib/test/doubles/models'

import type { TeamAuthVariables } from '@/middleware/auth'

const teamId = new ObjectId()
const userId = new ObjectId().toHexString()

let pendingInserts: Record<string, unknown>[] = []
let savedSentryConfig: {
  clientId?: string
  clientSecret?: string
  setupRedirect?: string
  encryptionKey?: string
}

useModels({
  sentryPendingOAuth: () => ({
    insertOne: async (doc: Record<string, unknown>) => {
      pendingInserts.push(doc)

      return { insertedId: doc._id }
    },
    deleteOne: async () => ({ deletedCount: 1 }),
  }),
  teamByosBindings: () => ({
    findOne: async () => ({
      sentryAccounts: [
        {
          id: new ObjectId('65f0a1b2c3d4e5f60718293a'),
          label: 'Existing Read-Only Sentry',
          userId: 'sentry-user-1',
          userName: 'Jane Sample',
          userEmail: 'jane@example.test',
          scope: 'org:read project:read team:read member:read event:read',
          createdAt: new Date('2026-12-01T00:00:00.000Z'),
        },
      ],
    }),
  }),
})

const { resolveSentryScopeParam, sentryAccountsRoutes } = await import('@/routes/sentry-accounts')

const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId', teamId.toHexString())
  c.set('userId', userId)
  c.set('teamRole', 'ADMINISTRATOR')
  await next()
})
app.route('/sentry-accounts', sentryAccountsRoutes)

beforeEach(() => {
  pendingInserts = []
  savedSentryConfig = { ...config.byos.sentry }
  config.byos.sentry.clientId = 'sentry-client-id'
  config.byos.sentry.clientSecret = 'sentry-client-secret'
  config.byos.sentry.setupRedirect = 'https://backend.example.invalid/sentry-app/setup'
  config.byos.sentry.encryptionKey = 'c'.repeat(64)
})

afterEach(() => {
  Object.assign(config.byos.sentry, savedSentryConfig)
})

describe('resolveSentryScopeParam', () => {
  test('defaults to read-only baseline scopes', () => {
    expect(resolveSentryScopeParam()).toBe('org:read project:read team:read member:read event:read')
    expect(resolveSentryScopeParam([])).toBe(
      'org:read project:read team:read member:read event:read',
    )
  })

  test('appends optional write scopes and auto-includes alerts:read with alerts:write', () => {
    expect(resolveSentryScopeParam(['event:write', 'project:releases'])).toBe(
      'org:read project:read team:read member:read event:read event:write project:releases',
    )
    expect(resolveSentryScopeParam(['alerts:write'])).toBe(
      'org:read project:read team:read member:read event:read alerts:write alerts:read',
    )
  })

  test('never includes org:admin or other disallowed scopes', () => {
    const resolved = resolveSentryScopeParam(['org:admin', 'member:admin', 'event:write'])

    expect(resolved).not.toContain('org:admin')
    expect(resolved).not.toContain('member:admin')
    expect(resolved).toContain('event:write')
  })
})

describe('POST /sentry-accounts/start-oauth', () => {
  test('omitting scopes starts a read-only OAuth grant', async () => {
    const res = await app.request('/sentry-accounts/start-oauth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })

    expect(res.status).toBe(200)
    const { authorizeUrl } = (await res.json()) as { authorizeUrl: string }
    const url = new URL(authorizeUrl)

    expect(url.searchParams.get('scope')).toBe(
      'org:read project:read team:read member:read event:read',
    )
    expect(pendingInserts).toHaveLength(1)
  })

  test('explicit optional write scopes are passed through to the authorize URL', async () => {
    const res = await app.request('/sentry-accounts/start-oauth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scopes: ['event:write', 'project:releases', 'alerts:write'],
        share: { mode: 'team' },
      }),
    })

    expect(res.status).toBe(200)
    const { authorizeUrl } = (await res.json()) as { authorizeUrl: string }
    const scopes = new URL(authorizeUrl).searchParams.get('scope')?.split(' ') ?? []

    expect(scopes).toEqual([
      'org:read',
      'project:read',
      'team:read',
      'member:read',
      'event:read',
      'event:write',
      'project:releases',
      'alerts:write',
      'alerts:read',
    ])
    expect(pendingInserts).toHaveLength(1)
    expect(pendingInserts[0]?.share).toEqual({ mode: 'team', memberIds: [] })
  })

  test.each([
    'org:admin',
    'org:write',
    'member:admin',
    'member:write',
    'project:admin',
    'event:admin',
    'team:admin',
  ])('rejects disallowed scope %s with 400 before creating a pending OAuth state', async (bad) => {
    const res = await app.request('/sentry-accounts/start-oauth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scopes: ['event:write', bad] }),
    })

    expect(res.status).toBe(400)
    expect(await res.text()).toContain('invalid_scopes')
    expect(pendingInserts).toHaveLength(0)
  })

  test('preserves existing read-only bindings unchanged in GET /', async () => {
    const res = await app.request('/sentry-accounts')

    expect(res.status).toBe(200)
    const data = (await res.json()) as { accounts: { scope: string }[] }

    expect(data.accounts).toHaveLength(1)
    expect(data.accounts[0]?.scope).toBe('org:read project:read team:read member:read event:read')
  })
})
