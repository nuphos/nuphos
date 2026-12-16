import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useModels } from '@/lib/test/doubles/models'

import { registerBindingAccessRoutes } from './access-routes'

import type { TeamAuthVariables } from '@/middleware/auth/types'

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
    c.set('teamId', teamId)
    c.set('teamRole', role)
    c.set('userId', userId)
    await next()
  })
  registerBindingAccessRoutes(scoped, 'linodeAccounts', () => ({
    id: bindingId.toHexString(),
    access: { memberAllowList, ownerUserId, updatedAt: new Date(0), updatedBy: 'u1' },
  }))

  return scoped.onError(errorHandler)
}

const put = (role: 'ADMINISTRATOR' | 'EDITOR', memberAllowList: string[], userId = 'admin') =>
  app(role, userId).request('/access', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberAllowList }),
  })

describe('registerBindingAccessRoutes', () => {
  test('shows admins the member list', async () => {
    const response = await app('ADMINISTRATOR').request('/access')

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ memberAllowList: ['u1', 'u2'], updatedBy: 'u1' })
  })

  test('keeps the list from editors who do not own the binding', async () => {
    expect((await app('EDITOR').request('/access')).status).toBe(403)
    expect((await put('EDITOR', ['*'])).status).toBe(403)
    expect(updates).toEqual([])
  })

  test('shares the binding it names with the team', async () => {
    const response = await put('ADMINISTRATOR', ['*'])

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      memberAllowList: ['*'],
      updatedBy: 'admin',
    })
    expect(updates[0]?.filter).toEqual({
      _id: new ObjectId(teamId),
      linodeAccounts: { $elemMatch: { id: bindingId, 'access.updatedAt': new Date(0) } },
    })
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': {
        memberAllowList: ['*'],
        ownerUserId: 'u1',
        updatedBy: 'admin',
      },
    })
  })

  test('refuses a list of chosen members', async () => {
    for (const list of [['u1', 'u2'], ['u2'], ['admin']]) {
      const response = await put('ADMINISTRATOR', list)

      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'binding_members_retired' } })
    }
    expect(updates).toEqual([])
  })

  test("refuses to make another member's shared binding private, even for an admin", async () => {
    for (const list of [['u1'], []]) {
      const response = await put('ADMINISTRATOR', list)

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: { code: 'binding_private' } })
    }
    memberAllowList = ['*']
    expect((await put('ADMINISTRATOR', ['u1'])).status).toBe(403)
    expect(updates).toEqual([])
  })

  test('lets the member who connected an older shared list make it private', async () => {
    expect((await put('EDITOR', ['u1'], 'u1')).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['u1'], ownerUserId: 'u1' },
    })
  })

  test("refuses '*' next to member ids", async () => {
    expect((await put('ADMINISTRATOR', ['*', 'u1'])).status).toBe(400)
  })

  test('reports a binding disconnected meanwhile', async () => {
    matchedCount = 0
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(404)
  })

  test('refuses to save over a list changed since this edit was allowed', async () => {
    matchedCount = 0
    stillBound = 1
    const response = await put('ADMINISTRATOR', ['*'])

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'binding_access_changed' } })
  })

  test("lets an admin see, but not share, another member's private binding", async () => {
    memberAllowList = ['u1']
    expect((await app('ADMINISTRATOR').request('/access')).status).toBe(200)
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(403)
    ownerUserId = undefined
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(403)
    expect(updates).toEqual([])
  })

  test('lets an admin who owns a private binding share it', async () => {
    memberAllowList = ['admin']
    ownerUserId = 'admin'
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(200)
  })

  test('lets an editor who owns the binding see and change who may use it', async () => {
    memberAllowList = ['u1']
    expect((await app('EDITOR', 'u1').request('/access')).status).toBe(200)
    expect((await put('EDITOR', ['u1', 'u2'], 'u1')).status).toBe(400)
    expect((await put('EDITOR', ['*'], 'u1')).status).toBe(200)
  })

  test('lets an editor make the binding they shared private again, but no one else', async () => {
    memberAllowList = ['*']
    expect((await put('EDITOR', ['u2'], 'u2')).status).toBe(403)
    expect((await put('EDITOR', ['*'], 'u2')).status).toBe(403)
    expect(updates).toEqual([])
    expect((await put('EDITOR', ['u1'], 'u1')).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['u1'], ownerUserId: 'u1' },
    })
  })

  test('lets the owner reopen a list that was emptied', async () => {
    memberAllowList = []
    expect((await put('EDITOR', ['u1'], 'u1')).status).toBe(200)
  })

  test('treats the one member of an older private list as its owner', async () => {
    memberAllowList = ['u1']
    ownerUserId = undefined
    expect((await app('EDITOR', 'u1').request('/access')).status).toBe(200)
    expect((await put('EDITOR', ['*'], 'u1')).status).toBe(200)
    expect((await app('EDITOR', 'u2').request('/access')).status).toBe(403)
  })

  test('keeps the inferred owner of an older private list once it is shared', async () => {
    memberAllowList = ['u1']
    ownerUserId = undefined
    expect((await put('EDITOR', ['*'], 'u1')).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['*'], ownerUserId: 'u1' },
    })
  })

  test('makes whoever makes an unowned shared binding private its owner, so they can still edit it', async () => {
    memberAllowList = ['u1', 'u2']
    ownerUserId = undefined
    expect((await put('ADMINISTRATOR', [])).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['admin'], ownerUserId: 'admin' },
    })
    memberAllowList = ['admin']
    ownerUserId = 'admin'
    expect((await put('ADMINISTRATOR', ['*'])).status).toBe(200)
  })

  test('lets an admin repair a list emptied before owners were kept, and makes them its owner', async () => {
    memberAllowList = []
    ownerUserId = undefined
    expect((await app('ADMINISTRATOR').request('/access')).status).toBe(200)
    expect((await put('ADMINISTRATOR', ['admin'])).status).toBe(200)
    expect(updates[0]?.update.$set).toMatchObject({
      'linodeAccounts.$.access': { memberAllowList: ['admin'], ownerUserId: 'admin' },
    })
    expect((await put('EDITOR', ['*'], 'u2')).status).toBe(403)
  })
})
