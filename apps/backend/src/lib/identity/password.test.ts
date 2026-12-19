import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { peerEnv } from '@/lib/test/client-peer'
import { useDb } from '@/lib/test/doubles/db'

import { signInWithPassword } from './password'

type Doc = Record<string, any>

// Password sign-in touches only these two collections. No user exists, so every
// admitted attempt fails the password check: what these tests measure is the
// quota in front of it, never a sign-in.
const collections = new Map<string, Doc[]>()
const docs = (name: string) => {
  if (!collections.has(name)) collections.set(name, [])

  return collections.get(name)!
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && '$exists' in value) {
      return (doc[key] !== undefined) === value.$exists
    }

    return doc[key] === value
  })
}

useDb({
  db: () => ({
    collection: (name: string) => ({
      findOne: (filter: Doc) =>
        Promise.resolve(docs(name).find((doc) => matches(doc, filter)) ?? null),
      findOneAndUpdate: (filter: Doc, update: Doc) => {
        const existing = docs(name).find((candidate) => matches(candidate, filter))
        const doc: Doc = existing ?? { ...filter, ...(update.$setOnInsert ?? {}) }

        if (!existing) docs(name).push(doc)
        for (const [field, by] of Object.entries(update.$inc ?? {})) {
          doc[field] = ((doc[field] as number | undefined) ?? 0) + (by as number)
        }

        return Promise.resolve({ ...doc })
      },
    }),
  }),
})

const PASSWORD = 'correct horse battery staple'

// Argon2 is the work the quota exists to bound and it is not what these tests
// are about; a real verify would only make 31 attempts slow. Restored in
// afterAll so no other suite inherits a stubbed password verifier.
const verify = spyOn(Bun.password, 'verify').mockImplementation(() => Promise.resolve(false))

// Every attempt against the failing Redis logs a warning; 61 of them would bury
// the test result. Restored with the spy above.
const quiet = spyOn(console, 'warn').mockImplementation(() => {})

beforeEach(() => {
  collections.clear()
  verify.mockImplementation(() => Promise.resolve(false))
})

afterAll(() => {
  quiet.mockRestore()
  verify.mockRestore()
})

/**
 * Redis on, as a production backend has it, but unusable: no URL and no
 * sentinels, so the client cannot be constructed and `withRedis` returns null
 * for every op. That is the failure a timeout or a refused connection also
 * reaches the caller as — `consumeQuota` reports all of them as 'unavailable' —
 * without the test waiting out 500ms per attempt.
 */
async function withUnreachableRedis<T>(work: () => Promise<T>): Promise<T> {
  const saved = { ...config.redis }

  config.redis.enabled = true
  config.redis.url = undefined
  config.redis.sentinels = []
  try {
    return await work()
  } finally {
    Object.assign(config.redis, saved)
  }
}

/** Distinct addresses per test: the in-process window is process-wide. */
const attempt = (address: string, prefix: string, index: number) =>
  signInWithPassword(
    { email: `${prefix}-${String(index)}@example.com`, password: PASSWORD },
    address,
  )

test('an unreachable Redis still refuses the 31st attempt from one address', async () => {
  const address = '198.51.100.51'

  await withUnreachableRedis(async () => {
    // Sequential on purpose: the work cap only lets four verifications run at
    // once, and a burst would be refused for that rather than for the quota.
    for (let index = 1; index <= 30; index++) {
      await expect(attempt(address, 'attacker', index)).rejects.toMatchObject({
        code: 'invalid_credentials',
      })
    }

    await expect(attempt(address, 'attacker', 31)).rejects.toMatchObject({ code: 'login_busy' })
  })

  // The refused attempt was stopped before the per-email upsert, so it left no
  // attempt document behind.
  expect(docs('password_login_attempts')).toHaveLength(30)
})

test('the local dev stack stays exempt from the fallback', async () => {
  const address = '198.51.100.52'
  const saved = config.localStack

  config.localStack = true
  try {
    await withUnreachableRedis(async () => {
      // Every account in the dev stack signs in from one loopback address, so a
      // window keyed on that address would lock the stack out of itself.
      for (let index = 1; index <= 31; index++) {
        await expect(attempt(address, 'dev', index)).rejects.toMatchObject({
          code: 'invalid_credentials',
        })
      }
    })
  } finally {
    Object.assign(config, { localStack: saved })
  }
})

test('the route answers 429 to the 31st sign-in, over HTTP and with the real client IP', async () => {
  const address = '198.51.100.53'
  const { auth } = await import('@/routes/auth')
  const app = new Hono().onError(errorHandler).route('/auth', auth)
  // The peer is what request-origin.ts reads under the default
  // CLIENT_IP_SOURCE=socket, so all 31 requests are one client.
  const signIn = async (index: number) =>
    (
      await app.request(
        '/auth/password/sign-in',
        {
          method: 'POST',
          body: JSON.stringify({ email: `route-${String(index)}@example.com`, password: PASSWORD }),
        },
        peerEnv(address),
      )
    ).status

  await withUnreachableRedis(async () => {
    const statuses: number[] = []

    for (let index = 1; index <= 31; index++) statuses.push(await signIn(index))

    expect(statuses.slice(0, 30)).toEqual(Array<number>(30).fill(401))
    expect(statuses[30]).toBe(429)
  })
})
