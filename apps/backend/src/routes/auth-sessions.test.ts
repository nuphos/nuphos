import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { requireAuth } from '@/middleware/auth'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useIdentitySessions } from '@/lib/test/doubles/identity-sessions'

import type * as dbActual from '@/lib/db'
import type * as identityActual from '@/lib/identity'

const USER = {
  id: '507f1f77bcf86cd799439011',
  email: 'dev@example.com',
  name: 'Dev',
  username: 'dev',
}
const CURRENT = '64b7f0c2a1b2c3d4e5f60001'
const revoked: [string, string][] = []
const othersRevoked: [string, string][] = []

// No account here has two-factor authentication, so no route asks for a code.
useDb({
  db: (() => ({
    collection: () => ({
      findOne: async () => ({ email: USER.email }),
      updateOne: async () => ({}),
      updateMany: async () => ({}),
      deleteMany: async () => ({}),
    }),
  })) as unknown as typeof dbActual.db,
})
useIdentity({
  authenticateToken: (async (token: string) => {
    // A user without a sign-in session.
    if (token === 'no-session') return { user: USER, cacheHit: false, provider: 'nuphos' }
    if (token === 'session')
      return { user: USER, cacheHit: false, provider: 'nuphos', sessionId: CURRENT }
    if (token === 'agent')
      return { user: USER, cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }

    return null
  }) as unknown as typeof identityActual.authenticateToken,
})
useIdentitySessions({
  listUserSessions: async (userId: string, currentId?: string) => [
    {
      id: CURRENT,
      current: currentId === CURRENT,
      createdAt: '',
      lastUsedAt: '',
      expiresAt: '',
      ip: null,
      userAgent: userId,
    },
  ],
  revokeOtherUserSessions: async (userId: string, keepId: string) => {
    othersRevoked.push([userId, keepId])

    return 2
  },
  revokeUserSession: async (userId: string, id: string) => {
    revoked.push([userId, id])

    return id === CURRENT
  },
})

const { auth } = await import('@/routes/auth')
const app = new Hono().onError(errorHandler).route('/auth', auth)
const call = (method: string, path: string, token: string) =>
  app.request(path, { method, headers: { Authorization: `Bearer ${token}` } })

beforeEach(() => {
  revoked.length = 0
  othersRevoked.length = 0
})

test('signing out the other devices keeps this one', async () => {
  const res = await call('DELETE', '/auth/sessions', 'session')

  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ revoked: 2 })
  expect(othersRevoked).toEqual([[USER.id, CURRENT]])
})

test('a credential without a sign-in session is asked to sign in again', async () => {
  const res = await call('GET', '/auth/sessions', 'no-session')

  expect(res.status).toBe(403)
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe('session_required')
})

test('connected AI tools need a sign-in session too', async () => {
  for (const [method, path] of [
    ['GET', '/auth/mcp-connections'],
    ['DELETE', '/auth/mcp-connections/mcp_1'],
  ] as const) {
    const res = await call(method, path, 'no-session')

    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('session_required')
    expect((await call(method, path, 'agent')).status).toBe(403)
  }
})

test('a session lists the account sessions and sees which one it is', async () => {
  const res = await call('GET', '/auth/sessions', 'session')

  expect(res.status).toBe(200)
  expect(((await res.json()) as { sessions: { current: boolean }[] }).sessions[0]!.current).toBe(
    true,
  )
})

test('`current` signs this client out', async () => {
  expect((await call('DELETE', '/auth/sessions/current', 'session')).status).toBe(204)
  expect(revoked).toEqual([[USER.id, CURRENT]])
})

test('an unknown session is a 404', async () => {
  expect((await call('DELETE', '/auth/sessions/64b7f0c2a1b2c3d4e5f60002', 'session')).status).toBe(
    404,
  )
})

test('an agent token cannot see or end sign-in sessions', async () => {
  expect((await call('GET', '/auth/sessions', 'agent')).status).toBe(403)
  expect((await call('DELETE', '/auth/sessions/current', 'agent')).status).toBe(403)
  expect(revoked).toEqual([])
})

test('an agent token cannot mint lasting credentials; a sign-in can', async () => {
  const minting = new Hono().onError(errorHandler).use('*', requireAuth)

  for (const path of ['/auth/cli-tokens', '/auth/device/approve', '/agent/devices/join-tokens'])
    minting.post(path, (c) => c.json({ minted: true }))
  const post = (path: string, token: string) =>
    minting.request(path, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })

  for (const path of ['/auth/cli-tokens', '/auth/device/approve', '/agent/devices/join-tokens']) {
    expect((await post(path, 'agent')).status).toBe(403)
    expect((await post(path, 'session')).status).toBe(200)
  }
})
