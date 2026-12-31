import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useModels } from '@/lib/test/doubles/models'

import { awsAccountsRoutes } from './aws-accounts'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { AwsRoleBinding } from '@/models'

const roleArn = 'arn:aws:iam::123456789012:role/emptied'
// An older binding whose list was emptied with no owner recorded: no one can use it.
const emptied = {
  id: new ObjectId(),
  roleArn,
  createdAt: new Date(),
  access: { memberAllowList: [], updatedAt: new Date(), updatedBy: 'someone' },
} as AwsRoleBinding
let roles: AwsRoleBinding[] = [emptied]

useByosAccount({
  listAwsBindingsForAccount: async () => roles,
  findAwsBindingByRoleArn: async (_teamId, arn) => roles.find((r) => r.roleArn === arn) ?? null,
})
useModels({
  teamByosBindings: () =>
    ({
      findOne: async () => ({ awsRoles: roles }),
      updateOne: async () => {
        roles = []

        return { matchedCount: 1, modifiedCount: 1 }
      },
      countDocuments: async () => 0,
    }) as never,
})

function request(path: string, init?: RequestInit) {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString() as VerifiedTeamId)
    c.set('userId', 'admin')
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  app.route('/', awsAccountsRoutes)

  return app.onError(errorHandler).request(path, init)
}

const bind = () =>
  request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roleArn }),
  })

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code

test('an admin can disconnect an emptied AWS role with no owner, then bind it again', async () => {
  const before = await bind()

  expect(before.status).toBe(409)
  expect(await errorCode(before)).toBe('role_already_bound')

  const disconnected = await request(`/123456789012?roleId=${emptied.id.toHexString()}`, {
    method: 'DELETE',
  })

  expect(disconnected.status).toBe(204)
  expect(roles).toEqual([])

  // Past the duplicate check; the test server has no AWS connector to assume the role with.
  const after = await bind()

  expect(after.status).not.toBe(409)
  expect(await errorCode(after)).toBe('connector_not_configured')
})
