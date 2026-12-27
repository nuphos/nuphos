// Upstash account creation against a real MongoDB. Store doubles accept any
// update filter/operator shape, so they miss MongoDB error 40 when `$push` and
// `$setOnInsert` target the same path.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import { upstashAccountsRoutes } from './upstash-accounts'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const USER_ID = 'user-upstash-admin'

function buildApp(teamId: ObjectId) {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamId', teamId.toHexString() as VerifiedTeamId)
    c.set('userId', USER_ID)
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  app.route('/', upstashAccountsRoutes)

  return app.onError(errorHandler)
}

function createAccount(app: ReturnType<typeof buildApp>, body: Record<string, unknown>) {
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href

  return input.url
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('upstash-accounts routes on a real database', () => {
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined
  let previousKey: string | undefined

  beforeAll(async () => {
    previousKey = process.env.UPSTASH_BYOK_ENCRYPTION_KEY
    process.env.UPSTASH_BYOK_ENCRYPTION_KEY = '00'.repeat(32)
    await connectDb()
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(((input: string | URL | Request) => {
      const url = requestUrl(input)

      if (url === 'https://api.upstash.com/v2/redis/databases') {
        return Promise.resolve(
          new Response('[]', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }

      return Promise.reject(new Error(`Unexpected fetch in test: ${url}`))
    }) as typeof fetch)
  })

  afterAll(async () => {
    fetchSpy?.mockRestore()
    if (previousKey === undefined) delete process.env.UPSTASH_BYOK_ENCRYPTION_KEY
    else process.env.UPSTASH_BYOK_ENCRYPTION_KEY = previousKey
    await closeDb()
  })

  test('creates the team bindings doc when Upstash is the first connector', async () => {
    const teamId = new ObjectId()
    const app = buildApp(teamId)

    const res = await createAccount(app, {
      label: 'Prod Upstash',
      email: 'ops@example.com',
      apiKey: 'upstash-test-key',
    })

    expect(res.status).toBe(201)
    const created = (await res.json()) as { id: string; label: string; email: string }

    expect(created.label).toBe('Prod Upstash')
    expect(created.email).toBe('ops@example.com')

    const doc = await teamByosBindings().findOne({ _id: teamId })

    expect(doc?.upstashAccounts?.map((a) => a.email)).toEqual(['ops@example.com'])
    expect(doc?.awsRoles).toEqual([])
  })

  test('binds into an existing team bindings doc that lacks upstashAccounts', async () => {
    const teamId = new ObjectId()
    const app = buildApp(teamId)

    await teamByosBindings().insertOne({ _id: teamId, awsRoles: [] } as never)

    const res = await createAccount(app, {
      label: 'Staging Upstash',
      email: 'staging@example.com',
      apiKey: 'upstash-test-key',
    })

    expect(res.status).toBe(201)
    const doc = await teamByosBindings().findOne({ _id: teamId })

    expect(doc?.upstashAccounts?.map((a) => a.email)).toEqual(['staging@example.com'])
  })

  test('returns 409 when binding the same email twice and allows a second distinct email', async () => {
    const teamId = new ObjectId()
    const app = buildApp(teamId)

    const first = await createAccount(app, {
      label: 'First',
      email: 'dup@example.com',
      apiKey: 'upstash-test-key',
    })

    expect(first.status).toBe(201)

    const duplicate = await createAccount(app, {
      label: 'Duplicate',
      email: 'dup@example.com',
      apiKey: 'upstash-test-key',
    })

    expect(duplicate.status).toBe(409)
    expect(((await duplicate.json()) as { error?: { code?: string } }).error?.code).toBe(
      'upstash_account_already_bound',
    )

    const second = await createAccount(app, {
      label: 'Second',
      email: 'other@example.com',
      apiKey: 'upstash-test-key',
    })

    expect(second.status).toBe(201)
    const doc = await teamByosBindings().findOne({ _id: teamId })

    expect(doc?.upstashAccounts?.map((a) => a.email)).toEqual([
      'dup@example.com',
      'other@example.com',
    ])
  })
})
