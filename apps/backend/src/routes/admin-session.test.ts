import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as identityActual from '@/lib/identity'

const ADMIN = {
  id: '507f1f77bcf86cd799439011',
  email: 'admin@example.com',
  name: 'Admin',
  username: 'admin',
  avatarURL: '',
  language: 'en-US',
  createdAt: '2026-01-01T00:00:00.000Z',
}
const NON_ADMIN = { ...ADMIN, id: '507f191e810c19729de860ea', email: 'user@example.com' }
const TEAM = {
  id: '64b5f1c2e4b0a1d2c3e4f5a6',
  name: 'Nuphos Admins',
  avatarUrl: '',
  ownerID: ADMIN.id,
  contactEmails: [ADMIN.email],
  createdAt: '2026-01-01T00:00:00.000Z',
}

const EDITOR = { ...ADMIN, id: '507f1f77bcf86cd799439012', email: 'editor@example.com' }
const VIEWER = { ...ADMIN, id: '507f1f77bcf86cd799439013', email: 'viewer@example.com' }
const TOKENS: Record<string, typeof ADMIN> = {
  'valid-admin-token': ADMIN,
  'valid-non-admin-token': NON_ADMIN,
  'valid-editor-token': EDITOR,
  'valid-viewer-token': VIEWER,
}
const ROLES: Record<string, identityActual.NuphosTeamRole> = {
  [ADMIN.id]: 'ADMINISTRATOR',
  [EDITOR.id]: 'EDITOR',
  [VIEWER.id]: 'VIEWER',
}

useIdentity({
  authenticateSession: (async (token: string) => {
    const user = TOKENS[token]

    return user ? { user, cacheHit: false, provider: 'nuphos' as const } : null
  }) as typeof identityActual.authenticateSession,
  getTeamMembership: (async (userId: string) => {
    const role = ROLES[userId]

    return role ? { role, team: TEAM } : null
  }) as typeof identityActual.getTeamMembership,
})

const { adminRoutes } = await import('@/routes/admin')
const { adminRoutes: ADMIN_ROUTES } = await import('@/generated/route-registry/admin.routes')

function app() {
  const outer = new Hono()

  outer.onError(errorHandler)
  outer.route('/admin', adminRoutes)

  return outer
}

describe('GET /admin/session', () => {
  test('returns the authenticated admin identity', async () => {
    const response = await app().request('/admin/session', {
      headers: { Cookie: 'nuphos_token=valid-admin-token' },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ userId: ADMIN.id })
  })

  test('rejects a missing or invalid session', async () => {
    const response = await app().request('/admin/session')

    expect(response.status).toBe(401)
  })

  test('rejects an authenticated user outside the admin team', async () => {
    const response = await app().request('/admin/session', {
      headers: { Cookie: 'nuphos_token=valid-non-admin-token' },
    })

    expect(response.status).toBe(403)
  })
})

test('a changed admin role applies to the next request', async () => {
  const status = async () =>
    (
      await app().request('/admin/session', {
        headers: { Cookie: 'nuphos_token=valid-admin-token' },
      })
    ).status

  try {
    expect(await status()).toBe(200)
    ROLES[ADMIN.id] = 'EDITOR'
    expect(await status()).toBe(403)
    ROLES[ADMIN.id] = 'ADMINISTRATOR'
    expect(await status()).toBe(200)
    delete ROLES[ADMIN.id]
    expect(await status()).toBe(403)
  } finally {
    ROLES[ADMIN.id] = 'ADMINISTRATOR'
  }
})

describe('admin team members without the Administrator role', () => {
  test.each(['editor', 'viewer'])('every admin route refuses the %s', async (role) => {
    const answered: string[] = []

    for (const [id, { method, path }] of Object.entries(ADMIN_ROUTES)) {
      const response = await app().request(path.replaceAll(/:\w+/g, ADMIN.id), {
        method: method.toUpperCase(),
        headers: { Cookie: `nuphos_token=valid-${role}-token` },
      })

      if (response.status !== 403) answered.push(`${id} ${response.status}`)
    }

    expect(answered).toEqual([])
  })
})
