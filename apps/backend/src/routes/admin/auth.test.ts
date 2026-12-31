import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { createUserSession } from '@/lib/identity/sessions'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { legacyRunJwt } from '@/lib/test/legacy-run-jwt'

import { requireAdmin } from './auth'

const USER = new ObjectId()
const sessions: Record<string, unknown>[] = []

useDb({
  db: () => ({
    collection: (name: string) => ({
      insertOne: async (doc: Record<string, unknown>) => {
        sessions.push(doc)
      },
      updateOne: async () => ({ modifiedCount: 1 }),
      findOne: async (filter: Record<string, unknown>) =>
        name === 'users'
          ? { _id: USER, email: 'admin@example.com', username: 'admin', createdAt: new Date() }
          : (sessions.find((doc) => doc.secretHash === filter.secretHash) ?? null),
    }),
  }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'ADMINISTRATOR' }) as never })
config.admin.teamId = new ObjectId().toHexString()

const app = new Hono()
  .use('*', requireAdmin)
  .all('*', (c) => c.text('ok'))
  .onError(errorHandler)

test('refuses a cross-site state change before reading the cookie', async () => {
  const response = await app.request('/skills/object', {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  })

  expect(response.status).toBe(403)
})

test('lets cross-site reads reach the normal cookie check', async () => {
  const response = await app.request('/skills', { headers: { 'Sec-Fetch-Site': 'cross-site' } })

  expect(response.status).toBe(401)
})

test('admin pages take a sign-in session cookie, not a run token', async () => {
  const as = (token: string) =>
    app.request('/skills', { headers: { cookie: `nuphos_token=${token}` } })

  expect((await as(legacyRunJwt(USER.toHexString()))).status).toBe(401)
  expect((await as(await createUserSession(USER.toHexString()))).status).toBe(200)
})
