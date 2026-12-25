// Binding an Upstash account against a real MongoDB, through the real route.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'
import { emptyTeamByosBindings, teamByosBindings } from '@/models'

import { upstashAccountsRoutes } from './upstash-accounts'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

useIdentity({ getTeamMembership: () => Promise.resolve(null) })

const MEMBER = new ObjectId().toHexString()
const KEY_ENV = 'UPSTASH_BYOK_ENCRYPTION_KEY'
const savedKey = process.env[KEY_ENV]
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined

function arrange() {
  const team = new ObjectId()
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamId', team.toHexString() as VerifiedTeamId)
    c.set('userId', MEMBER)
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  app.route('/upstash-accounts', upstashAccountsRoutes)
  app.onError(errorHandler)

  const bind = (email: string) =>
    app.request('/upstash-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Fixture', email, apiKey: 'fixture-key' }),
    })
  const stored = () => teamByosBindings().findOne({ _id: team })
  const emails = async () => (await stored())?.upstashAccounts?.map((account) => account.email)

  return { team, bind, stored, emails }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Upstash account bind on a real database', () => {
  beforeAll(async () => {
    await connectDb()
    process.env[KEY_ENV] = '00'.repeat(32)
    // Upstash accepts the credentials.
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((() =>
      Promise.resolve(Response.json([]))) as unknown as typeof fetch)
  })
  afterAll(async () => {
    fetchSpy?.mockRestore()
    if (savedKey === undefined) Reflect.deleteProperty(process.env, KEY_ENV)
    else process.env[KEY_ENV] = savedKey
    await closeDb()
  })

  test("a team's first connector creates a complete bindings document", async () => {
    const { bind, stored, emails } = arrange()

    expect((await bind('first@example.com')).status).toBe(201)
    expect(await emails()).toEqual(['first@example.com'])
    expect(Object.keys((await stored()) ?? {})).toEqual(
      expect.arrayContaining(Object.keys(emptyTeamByosBindings())),
    )
  })

  test('a team with a bindings document appends the account', async () => {
    const { team, bind, emails } = arrange()

    await teamByosBindings().insertOne({
      _id: team,
      ...emptyTeamByosBindings(),
      updatedAt: new Date(),
    })

    expect((await bind('first@example.com')).status).toBe(201)
    expect((await bind('second@example.com')).status).toBe(201)
    expect(await emails()).toEqual(['first@example.com', 'second@example.com'])
  })

  test('binding the same account twice is a conflict', async () => {
    const { bind, emails } = arrange()

    expect((await bind('same@example.com')).status).toBe(201)
    const again = await bind('same@example.com')

    expect(again.status).toBe(409)
    expect(((await again.json()) as { error?: { code?: string } }).error?.code).toBe(
      'upstash_account_already_bound',
    )
    expect(await emails()).toEqual(['same@example.com'])
  })
})
