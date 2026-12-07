import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'

import type { TeamAuthVariables } from '@/middleware/auth'

process.env.TEABLE_BYOK_ENCRYPTION_KEY = 'c'.repeat(64)

const { encryptTeableSecret } = await import('@/lib/byos/secrets')
const { teableAccountsRoutes } = await import('./teable-accounts')

const accountId = new ObjectId().toHexString()
const TOKEN = 'teable_acc_secret'
const binding = {
  id: new ObjectId(accountId),
  label: 'crm',
  baseUrl: 'https://crm.example.com/api',
  encryptedToken: encryptTeableSecret(TOKEN),
  createdAt: new Date(),
  access: {
    memberAllowList: ['owner'],
    ownerUserId: 'owner',
    updatedAt: new Date(),
    updatedBy: 'owner',
  },
}

useByosAccount({ findTeableAccount: async () => binding })

function app(userId: string) {
  const root = new Hono<{ Variables: TeamAuthVariables }>()

  root.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString())
    c.set('userId', userId)
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  root.route('/', teableAccountsRoutes)

  return root.onError(errorHandler)
}

test("an admin cannot read another member's private Teable token", async () => {
  expect((await app('admin').request(`/${accountId}/credentials`)).status).toBe(403)
})

test('its owner gets the token, uncached', async () => {
  const res = await app('owner').request(`/${accountId}/credentials`)

  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('no-store')
  expect(((await res.json()) as { token: string }).token).toBe(TOKEN)
})

test('no other GET response carries the token', async () => {
  const res = await app('owner').request(`/${accountId}`)

  expect(res.status).toBe(200)
  expect(await res.text()).not.toContain(TOKEN)
})

test('a private or metadata base URL is refused at bind time', async () => {
  const res = await app('owner').request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'x', token: 't', baseUrl: 'http://169.254.169.254/latest' }),
  })

  expect(res.status).toBe(400)
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
    'invalid_teable_base_url',
  )
})
