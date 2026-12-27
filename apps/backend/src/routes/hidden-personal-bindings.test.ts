import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useModels } from '@/lib/test/doubles/models'

import { linodeAccountsRoutes } from './linode-accounts'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const access = (memberAllowList: string[], ownerUserId?: string) => ({
  memberAllowList,
  ...(ownerUserId ? { ownerUserId } : {}),
  updatedAt: new Date(),
  updatedBy: ownerUserId ?? 'admin',
})
const account = (label: string, memberAllowList: string[], owner?: string) => ({
  id: new ObjectId(),
  label,
  encryptedToken: 'encrypted',
  createdAt: new Date(),
  access: access(memberAllowList, owner),
})
const personal = account('personal', ['owner'], 'owner')
const shared = account('shared', ['*'], 'owner')
// An older list emptied with no owner recorded: no one can use it.
const emptied = account('emptied', [])
const accounts = [personal, shared, emptied]
const disconnected: ObjectId[] = []

useModels({
  teamByosBindings: () => ({
    findOne: async () => ({ linodeAccounts: accounts }),
    updateOne: async (
      _filter: unknown,
      update: { $pull: { linodeAccounts: { id: ObjectId } } },
    ) => {
      disconnected.push(update.$pull.linodeAccounts.id)

      return { matchedCount: 1, modifiedCount: 1 }
    },
    countDocuments: async () => 1,
  }),
})
useByosAccount({
  findLinodeAccount: async (_teamId: ObjectId, id: ObjectId) =>
    accounts.find((entry) => entry.id.equals(id)) ?? null,
})

function app(userId: string, teamRole: string) {
  const root = new Hono<{ Variables: TeamAuthVariables }>()

  root.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString() as VerifiedTeamId)
    c.set('userId', userId)
    c.set('teamRole', teamRole as never)
    await next()
  })
  root.route('/', linodeAccountsRoutes)

  return root.onError(errorHandler)
}

const labels = async (res: Response) =>
  ((await res.json()) as { accounts: { label: string }[] }).accounts.map((a) => a.label)

test("an admin does not see another member's personal connector in the list", async () => {
  expect(await labels(await app('admin', 'ADMINISTRATOR').request('/'))).toEqual([
    'shared',
    'emptied',
  ])
  expect(await labels(await app('member', 'EDITOR').request('/'))).toEqual(['shared', 'emptied'])
  expect(await labels(await app('owner', 'EDITOR').request('/'))).toEqual([
    'personal',
    'shared',
    'emptied',
  ])
})

test("an admin cannot open another member's personal connector", async () => {
  const path = `/${personal.id.toHexString()}`

  expect((await app('admin', 'ADMINISTRATOR').request(path)).status).toBe(404)
  expect((await app('member', 'EDITOR').request(path)).status).toBe(404)
  expect((await app('owner', 'EDITOR').request(path)).status).toBe(200)
  expect((await app('admin', 'ADMINISTRATOR').request(`/${shared.id.toHexString()}`)).status).toBe(
    200,
  )
})

test('an admin can disconnect an emptied connector that has no owner', async () => {
  const path = `/${emptied.id.toHexString()}`

  expect((await app('admin', 'ADMINISTRATOR').request(path)).status).toBe(200)
  expect((await app('admin', 'ADMINISTRATOR').request(path, { method: 'DELETE' })).status).toBe(204)
  expect(disconnected.map((id) => id.toHexString())).toEqual([emptied.id.toHexString()])
})
