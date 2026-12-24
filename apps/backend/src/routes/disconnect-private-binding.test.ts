import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useModels } from '@/lib/test/doubles/models'

import { awsAccountsRoutes } from './aws-accounts'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const roleId = new ObjectId()
let memberAllowList: string[] = []
let pulled = 0

const role = () => ({
  id: roleId,
  roleArn: 'arn:aws:iam::123456789012:role/owned',
  access: { memberAllowList, ownerUserId: 'owner', updatedAt: new Date(), updatedBy: 'owner' },
})

useByosAccount({ listAwsBindingsForAccount: async () => [role()] as never })
useModels({
  teamByosBindings: () => ({
    updateOne: () => {
      pulled += 1

      return Promise.resolve({ matchedCount: 1, modifiedCount: 1 })
    },
  }),
})

beforeEach(() => {
  pulled = 0
})

function disconnect(userId: string) {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString() as VerifiedTeamId)
    c.set('userId', userId)
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  app.route('/', awsAccountsRoutes)

  return app
    .onError(errorHandler)
    .request(`/123456789012?roleId=${roleId.toHexString()}`, { method: 'DELETE' })
}

test("an admin cannot reach another member's personal AWS role to disconnect it", async () => {
  memberAllowList = ['owner']
  expect((await disconnect('admin')).status).toBe(404)
  expect(pulled).toBe(0)
})

test('its owner can disconnect it, and an admin can disconnect a shared one', async () => {
  memberAllowList = ['owner']
  expect((await disconnect('owner')).status).toBe(204)
  memberAllowList = ['*']
  expect((await disconnect('admin')).status).toBe(204)
})

test('an admin disconnects an older list naming others, whose owner may have left', async () => {
  memberAllowList = ['owner', 'u2']
  expect((await disconnect('admin')).status).toBe(204)
  expect(pulled).toBe(1)
  memberAllowList = ['u2']
  expect((await disconnect('admin')).status).toBe(204)
  expect((await disconnect('owner')).status).toBe(204)
})
