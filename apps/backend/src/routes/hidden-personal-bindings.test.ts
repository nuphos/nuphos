import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useModels } from '@/lib/test/doubles/models'

import { linodeAccountsRoutes } from './linode-accounts'

import type { TeamAuthVariables } from '@/middleware/auth'

const access = (memberAllowList: string[], ownerUserId: string) => ({
  memberAllowList,
  ownerUserId,
  updatedAt: new Date(),
  updatedBy: ownerUserId,
})
const account = (label: string, memberAllowList: string[], owner: string) => ({
  id: new ObjectId(),
  label,
  encryptedToken: 'encrypted',
  createdAt: new Date(),
  access: access(memberAllowList, owner),
})
const personal = account('personal', ['owner'], 'owner')
const shared = account('shared', ['*'], 'owner')
const accounts = [personal, shared]

useModels({
  teamByosBindings: () => ({ findOne: async () => ({ linodeAccounts: accounts }) }),
})
useByosAccount({
  findLinodeAccount: async (_teamId: ObjectId, id: ObjectId) =>
    accounts.find((entry) => entry.id.equals(id)) ?? null,
})

function app(userId: string, teamRole: string) {
  const root = new Hono<{ Variables: TeamAuthVariables }>()

  root.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString())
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
  expect(await labels(await app('admin', 'ADMINISTRATOR').request('/'))).toEqual(['shared'])
  expect(await labels(await app('member', 'EDITOR').request('/'))).toEqual(['shared'])
  expect(await labels(await app('owner', 'EDITOR').request('/'))).toEqual(['personal', 'shared'])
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
