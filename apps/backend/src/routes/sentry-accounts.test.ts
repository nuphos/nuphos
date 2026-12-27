import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptSentrySecret } from '@/lib/byos/secrets'
import { errorHandler } from '@/lib/errors'
import { useModels } from '@/lib/test/doubles/models'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { SentryAccountBinding } from '@/models'

const teamId = new ObjectId()
const userId = new ObjectId().toHexString()

let currentRole: 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER' = 'ADMINISTRATOR'
let pendingInserts: Record<string, unknown>[] = []
let storedBindings: SentryAccountBinding[] = []
let savedSentryKeyEnv: string | undefined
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
    findOne: async () => ({ sentryAccounts: storedBindings }),
    updateOne: async (_filter: unknown, update: Record<string, unknown>) => {
      const setObj = update.$set as Record<string, unknown> | undefined
      const pushObj = update.$push as { sentryAccounts?: SentryAccountBinding } | undefined

      if (setObj && 'sentryAccounts.$[el]' in setObj) {
        const next = setObj['sentryAccounts.$[el]'] as SentryAccountBinding

        storedBindings = storedBindings.map((row) => (row.id.equals(next.id) ? next : row))
      } else if (pushObj?.sentryAccounts) {
        storedBindings.push(pushObj.sentryAccounts)
      }

      return { modifiedCount: 1 }
    },
  }),
})

const { resolveSentryScopeParam, sentryAccountsRoutes } = await import('@/routes/sentry-accounts')
const { persistSentryBinding } = await import('@/routes/sentry-app')

const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId', teamId.toHexString() as VerifiedTeamId)
  c.set('userId', userId)
  c.set('teamRole', currentRole)
  await next()
})
app.route('/sentry-accounts', sentryAccountsRoutes)

beforeEach(() => {
  currentRole = 'ADMINISTRATOR'
  pendingInserts = []
  savedSentryKeyEnv = process.env.SENTRY_TOKEN_ENCRYPTION_KEY
  process.env.SENTRY_TOKEN_ENCRYPTION_KEY = 'c'.repeat(64)
  savedSentryConfig = { ...config.byos.sentry }
  config.byos.sentry.clientId = 'sentry-client-id'
  config.byos.sentry.clientSecret = 'sentry-client-secret'
  config.byos.sentry.setupRedirect = 'https://backend.example.invalid/sentry-app/setup'
  config.byos.sentry.encryptionKey = 'c'.repeat(64)
  storedBindings = [
    {
      id: new ObjectId('65f0a1b2c3d4e5f60718293a'),
      label: 'Existing Read-Only Sentry',
      userId: 'sentry-user-1',
      userName: 'Jane Sample',
      userEmail: 'jane@example.test',
      scope: 'org:read project:read team:read member:read event:read',
      encryptedAccessToken: encryptSentrySecret('tok-old'),
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      access: {
        memberAllowList: ['*'],
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedBy: userId,
      },
    },
  ]
})

afterEach(() => {
  Object.assign(config.byos.sentry, savedSentryConfig)
  if (savedSentryKeyEnv === undefined) delete process.env.SENTRY_TOKEN_ENCRYPTION_KEY
  else process.env.SENTRY_TOKEN_ENCRYPTION_KEY = savedSentryKeyEnv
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
    expect(pendingInserts[0]?.share).toEqual({ mode: 'team' })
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

  test.each(['EDITOR', 'VIEWER'] as const)(
    'rejects non-Administrator role %s with 403',
    async (role) => {
      currentRole = role
      const res = await app.request('/sentry-accounts/start-oauth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scopes: ['event:write'] }),
      })

      expect(res.status).toBe(403)
      expect(pendingInserts).toHaveLength(0)
    },
  )

  test('preserves existing read-only bindings unchanged in GET / and stores token-response scope on reconnect', async () => {
    const beforeRes = await app.request('/sentry-accounts')

    expect(beforeRes.status).toBe(200)
    const before = (await beforeRes.json()) as { accounts: { scope: string }[] }

    expect(before.accounts[0]?.scope).toBe('org:read project:read team:read member:read event:read')

    // Reconnecting the same Sentry account persists the exact scope returned by
    // Sentry's token exchange while preserving the existing binding ID.
    await persistSentryBinding(
      teamId,
      {
        userId: 'sentry-user-1',
        userName: 'Jane Sample',
        userEmail: 'jane@example.test',
        scope: 'org:read project:read team:read member:read event:read event:write',
        encryptedAccessToken: encryptSentrySecret('tok-new'),
        encryptedRefreshToken: null,
        accessTokenExpiresAt: null,
      },
      { memberAllowList: ['*'], updatedAt: new Date(), updatedBy: userId },
    )

    const afterRes = await app.request('/sentry-accounts')
    const after = (await afterRes.json()) as { accounts: { id: string; scope: string }[] }

    expect(after.accounts).toHaveLength(1)
    expect(after.accounts[0]?.id).toBe('65f0a1b2c3d4e5f60718293a')
    expect(after.accounts[0]?.scope).toBe(
      'org:read project:read team:read member:read event:read event:write',
    )
  })
})
