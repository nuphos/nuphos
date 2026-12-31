import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useModels } from '@/lib/test/doubles/models'
import { createRouter } from '@/routes/registry/router'

import { handleBindingAccess } from './access-routes'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth/types'

const teamId = new ObjectId().toHexString()
const bindingId = new ObjectId()
let updates: { filter: Record<string, unknown>; update: Record<string, unknown> }[] = []
let matchedCount = 1
let memberAllowList = ['u1', 'u2']
let ownerUserId: string | undefined = 'u1'
// Whether the binding is still there when a save matches nothing.
let stillBound = 0

useModels({
  teamByosBindings: () => ({
    updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      updates.push({ filter, update })

      return { matchedCount }
    },
    countDocuments: async () => stillBound,
  }),
})

beforeEach(() => {
  updates = []
  matchedCount = 1
  stillBound = 0
  memberAllowList = ['u1', 'u2']
  ownerUserId = 'u1'
})

function app(role: 'ADMINISTRATOR' | 'EDITOR', userId = 'admin') {
  const scoped = new Hono<{ Variables: TeamAuthVariables }>()

  scoped.use('*', async (c, next) => {
    c.set('teamId', teamId as VerifiedTeamId)
    c.set('teamRole', role)
    c.set('userId', userId)
    await next()
  })
  const router = createRouter(
    '/teams/:teamId/linode-accounts/:accountId',
    new Hono<{ Variables: TeamAuthVariables }>(),
  )

  handleBindingAccess(
    router,
    { get: 'teams.linodeAccounts.access.list', put: 'teams.linodeAccounts.access.put' },
    'linodeAccounts',
    () => ({
      id: bindingId.toHexString(),
      access: { memberAllowList, ownerUserId, updatedAt: new Date(0), updatedBy: 'u1' },
    }),
  )
  scoped.route('/', router.mount())

  return scoped.onError(errorHandler)
}

const put = (role: 'ADMINISTRATOR' | 'EDITOR', memberAllowList: string[], userId = 'admin') =>
  app(role, userId).request('/access', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberAllowList }),
  })

describe('handleBindingAccess', () => {
  test('shows everyone a shared binding', async () => {
    memberAllowList = ['*']
    for (const [role, userId] of [
      ['ADMINISTRATOR', 'admin'],
      ['EDITOR', 'u3'],
    ] as const) {
      const response = await app(role, userId).request('/access')

      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ memberAllowList: ['*'], ownerUserId: 'u1' })
    }
  })

  test('shows an older list naming others as the owner alone, to everyone, so an admin can find it', async () => {
    const own = await app('EDITOR', 'u1').request('/access')

    expect(own.status).toBe(200)
    expect(await own.json()).toMatchObject({ memberAllowList: ['u1'], ownerUserId: 'u1' })
    for (const [role, userId] of [
      ['ADMINISTRATOR', 'admin'],
      ['EDITOR', 'u2'],
    ] as const) {
      expect((await app(role, userId).request('/access')).status).toBe(200)
    }
  })

  test("hides a member's personal binding from everyone else, admins included", async () => {
    memberAllowList = ['u1']
    expect((await app('EDITOR', 'u1').request('/access')).status).toBe(200)
    for (const [role, userId] of [
      ['ADMINISTRATOR', 'admin'],
      ['EDITOR', 'u2'],
    ] as const) {
      const response = await app(role, userId).request('/access')

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } })
    }
    ownerUserId = undefined
    expect((await app('ADMINISTRATOR').request('/access')).status).toBe(403)
  })

  test('shows an emptied list with no owner as shared, which no one can switch', async () => {
    memberAllowList = []
    ownerUserId = undefined
    const response = await app('ADMINISTRATOR').request('/access')

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ memberAllowList: ['*'], ownerUserId: null })
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(403)
    expect(updates).toHaveLength(0)
  })

  test('lets the member who connected a binding share it with the team', async () => {
    memberAllowList = ['u1']
    const response = await put('EDITOR', ['*'], 'u1')

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ memberAllowList: ['*'], updatedBy: 'u1' })
    expect(updates[0]?.filter).toEqual({
      _id: new ObjectId(teamId),
      linodeAccounts: { $elemMatch: { id: bindingId, 'access.updatedAt': new Date(0) } },
    })
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['*'], ownerUserId: 'u1', updatedBy: 'u1' },
    })
  })

  test('lets the member who connected a shared binding make it personal again', async () => {
    memberAllowList = ['*']
    expect((await put('EDITOR', ['u1'], 'u1')).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['u1'], ownerUserId: 'u1' },
    })
  })

  test('lets no one else switch a binding, admins included', async () => {
    for (const list of [['*'], ['u1', 'u2'], ['u1']]) {
      memberAllowList = list
      for (const body of [['*'], ['admin'], []]) {
        const response = await put('ADMINISTRATOR', body)

        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: { code: 'binding_private' } })
      }
      expect((await put('EDITOR', ['u2'], 'u2')).status).toBe(403)
    }
    memberAllowList = ['*']
    ownerUserId = undefined
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(403)
    expect(updates).toEqual([])
  })

  test('refuses a list of chosen members', async () => {
    for (const list of [['u1', 'u2'], ['u2']]) {
      const response = await put('EDITOR', list, 'u1')

      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'binding_members_retired' } })
    }
    expect(updates).toEqual([])
  })

  test("refuses '*' next to member ids", async () => {
    expect((await put('EDITOR', ['*', 'u1'], 'u1')).status).toBe(400)
  })

  test('reports a binding disconnected meanwhile', async () => {
    matchedCount = 0
    expect((await put('EDITOR', ['*'], 'u1')).status).toBe(404)
  })

  test('refuses to save over a list changed since this edit was allowed', async () => {
    matchedCount = 0
    stillBound = 1
    const response = await put('EDITOR', ['*'], 'u1')

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'binding_access_changed' } })
  })

  test('lets the owner reopen a list that was emptied', async () => {
    memberAllowList = []
    expect((await put('EDITOR', ['u1'], 'u1')).status).toBe(200)
  })

  test('treats the one member of an older personal list as its owner, and keeps them once shared', async () => {
    memberAllowList = ['u1']
    ownerUserId = undefined
    expect((await app('EDITOR', 'u1').request('/access')).status).toBe(200)
    expect((await put('EDITOR', ['*'], 'u1')).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['*'], ownerUserId: 'u1' },
    })
  })
})
