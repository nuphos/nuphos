import { randomBytes } from 'node:crypto'

import { afterAll, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import {
  getDeletionRequest,
  requestAccountDeletion,
  updateDeletionRequest,
} from './account-deletion'
import { AI_CONSENT_VERSION, readAIConsent, saveAIConsent } from './ai-consent'
import { revokeAllCliTokens } from './cli-tokens'
import { setPasswordWithEmailCode, signInWithPassword } from './password'
import {
  createUserSession,
  listUserSessions,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeUserSession,
} from './sessions'
import { mapUser } from './shared'

import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { errorHandler } from '@/lib/errors'
import { sha256Hex } from '@/lib/journal/hashing'
import { clientIp } from '@/lib/request-origin'
import { contextWithPeer } from '@/lib/test/client-peer'
import { useDb } from '@/lib/test/doubles/db'
import { useDownloadHandoffRateLimit } from '@/lib/test/doubles/download-handoff-rate-limit'
import { useEmailOtp } from '@/lib/test/doubles/email-otp'
import { real as realIdentity, useIdentity } from '@/lib/test/doubles/identity'
import { legacyRunJwt } from '@/lib/test/legacy-run-jwt'
import { requireAuth } from '@/middleware/auth/core'

import type { QuotaWindow } from '@/lib/download-handoff-rate-limit'
import type { NuphosUserDoc } from './shared'

type Doc = Record<string, any>
const testPassword = randomBytes(24).toString('base64url')
const wrongPassword = randomBytes(24).toString('base64url')
const USER = new ObjectId('000000000000000000000001')
const OTHER = new ObjectId('000000000000000000000002')
const collections = new Map<string, Doc[]>()
let failingCollection: string | null = null
const docs = (name: string) => {
  if (!collections.has(name)) collections.set(name, [])

  return collections.get(name)!
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (value instanceof ObjectId) return String(doc[key]) === String(value)
    if (value && typeof value === 'object') {
      if ('$exists' in value) return (doc[key] !== undefined) === value.$exists
      if ('$ne' in value) return String(doc[key]) !== String(value.$ne)
      if ('$gt' in value) return doc[key] > value.$gt
    }

    return doc[key] === value
  })
}
useDb({
  db: () => ({
    collection: (name: string) => ({
      findOne: async (filter: Doc) => docs(name).find((doc) => matches(doc, filter)) ?? null,
      insertOne: async (doc: Doc) => {
        docs(name).push(doc)
      },
      deleteOne: async (filter: Doc) => {
        const kept = docs(name).filter((doc) => !matches(doc, filter))
        const deletedCount = docs(name).length - kept.length

        collections.set(name, kept)

        return { deletedCount }
      },
      findOneAndUpdate: async (filter: Doc, update: Doc) => {
        let doc = docs(name).find((doc) => matches(doc, filter))

        if (!doc) {
          const inserted: Doc = { ...filter, ...update.$setOnInsert }

          docs(name).push(inserted)
          doc = inserted
        }
        for (const [key, value] of Object.entries(update.$inc ?? {}))
          doc[key] = Number(doc[key] ?? 0) + Number(value)

        return doc
      },
      updateOne: async (filter: Doc, update: Doc, options?: Doc) => {
        let doc = docs(name).find((doc) => matches(doc, filter))

        if (!doc && options?.upsert) {
          const inserted: Doc = { ...filter, ...update.$setOnInsert }

          docs(name).push(inserted)
          doc = inserted
        }
        if (!doc) return { matchedCount: 0 }
        Object.assign(doc, update.$set)

        return { matchedCount: 1 }
      },
      updateMany: async (filter: Doc, update: Doc) => {
        const found = docs(name).filter((doc) => matches(doc, filter))

        for (const doc of found) Object.assign(doc, update.$set)

        return { matchedCount: found.length }
      },
      deleteMany: async (filter: Doc) => {
        const kept = docs(name).filter((doc) => !matches(doc, filter))
        const deletedCount = docs(name).length - kept.length

        collections.set(name, kept)

        return { deletedCount }
      },
      find: (filter: Doc) => {
        const hits = docs(name).filter((doc) => matches(doc, filter))
        const toArray = async () => {
          if (failingCollection === name) {
            failingCollection = null
            throw new Error('database unavailable')
          }

          return hits
        }
        const cursor = { sort: () => cursor, limit: () => cursor, toArray }

        return cursor
      },
      findOneAndDelete: async (filter: Doc) => {
        const doc = docs(name).find((doc) => matches(doc, filter)) ?? null

        collections.set(
          name,
          docs(name).filter((other) => other !== doc),
        )

        return doc
      },
    }),
  }),
})
let otpValid = true

useEmailOtp({
  verifyEmailOtp: async (email: string, code: string) => {
    if (!otpValid || code !== '123456') throw new Error('Invalid OTP')
    otpValid = false
    const doc = docs('users').find((doc) => doc.email === email)!

    return mapUser(doc as NuphosUserDoc)
  },
})

// Password sign-in consumes an IP quota through the same primitive as email-otp.
// Redis is absent in tests, so the stub below answers 'unavailable', which the
// password route turns into the in-process window (see password.test.ts). The
// per-email lockout below still applies.
//
// The per-test installer below carries the recorder: it records every
// consumeQuota call and answers 'unavailable' by default, swapping in a
// 'limited' stub for the assertions that need it. A no-arg call drops back to
// this recording base, so the fail-open default stays in place for every test.
const calls: QuotaWindow[] = []

// Per-test installer for the IP-quota test. Captured at suite scope so the
// stub can be swapped inside a test body without re-registering
// beforeEach/afterAll, which the double registry does for every install call.
// The recording base answers 'unavailable' for every other test; the IP-quota
// test swaps in 'limited' via setRateLimit({...}).
const setRateLimit = useDownloadHandoffRateLimit({
  consumeQuota: (window: QuotaWindow) => {
    calls.push(window)

    return Promise.resolve('unavailable')
  },
})

// The password attempt counter is keyed by 15-minute window, so a test that
// signs in twice must not cross one.
afterAll(() => setSystemTime())

beforeEach(() => {
  setSystemTime(new Date())
  collections.clear()
  calls.length = 0
  otpValid = true
  failingCollection = null
  docs('users').push({
    _id: USER,
    email: 'review@example.com',
    name: 'Review',
    username: 'review',
    avatarURL: '',
    language: 'en-US',
    createdAt: new Date(),
    updatedAt: new Date(),
  })
})

test('consent defaults off, rejects stale notices, and is scoped to the authenticated account', async () => {
  expect((await readAIConsent(String(USER))).accepted).toBe(false)
  await expect(
    saveAIConsent(String(USER), { version: 'old', accepted: true }),
  ).rejects.toMatchObject({ code: 'invalid_consent' })
  await saveAIConsent(String(USER), {
    version: AI_CONSENT_VERSION,
    accepted: true,
    userId: String(OTHER),
  })
  expect((await readAIConsent(String(USER))).accepted).toBe(true)
  await saveAIConsent(String(USER), { version: AI_CONSENT_VERSION, accepted: false })
  expect((await readAIConsent(String(USER))).accepted).toBe(false)
})

test('deletion requires email proof and persists one deadline across retries', async () => {
  const user = mapUser(docs('users')[0] as NuphosUserDoc)

  await expect(
    requestAccountDeletion(user, { confirmation: 'DELETE', code: '000000' }),
  ).rejects.toThrow('Invalid OTP')
  expect((await getDeletionRequest(user.id)).request).toBeNull()
  const first = await requestAccountDeletion(user, {
    confirmation: 'DELETE',
    code: '123456',
    userId: String(OTHER),
  })
  const second = await requestAccountDeletion(user, { confirmation: 'DELETE', code: '123456' })

  expect(second).toEqual(first)
  expect(docs('account_deletion_requests')).toHaveLength(1)
  expect(docs('account_deletion_requests')[0]!._id).toBe(user.id)
  expect(first.request!.dueAt.getTime() - first.request!.requestedAt.getTime()).toBe(30 * 86400000)
  expect(docs('users')).toHaveLength(1)
})

test('a deletion request removes the uploaded photo but no one else’s', async () => {
  docs('user_avatars').push({ userId: USER, hash: 'a' }, { userId: OTHER, hash: 'b' })
  await requestAccountDeletion(mapUser(docs('users')[0] as NuphosUserDoc), {
    confirmation: 'DELETE',
    code: '123456',
  })
  expect(docs('user_avatars').map((doc) => String(doc.userId))).toEqual([String(OTHER)])
})

test('a repeated deletion request finishes a cleanup that failed the first time', async () => {
  const user = mapUser(docs('users')[0] as NuphosUserDoc)

  docs('personal_credentials').push({ _id: new ObjectId(), userId: user.id, provider: 'linear' })
  docs('user_avatars').push({ userId: USER, hash: 'a' })
  failingCollection = 'personal_credentials'
  await expect(
    requestAccountDeletion(user, { confirmation: 'DELETE', code: '123456' }),
  ).rejects.toThrow('database unavailable')
  const { dueAt } = docs('account_deletion_requests')[0]!

  await requestAccountDeletion(user, { confirmation: 'DELETE', code: '123456' })
  expect(docs('personal_credentials')).toEqual([])
  expect(docs('user_avatars')).toEqual([])
  expect(docs('account_deletion_requests')).toHaveLength(1)
  expect(docs('account_deletion_requests')[0]!.dueAt).toBe(dueAt)
})

test('admin cannot falsely complete a deletion while a soft-deleted identity remains', async () => {
  docs('account_deletion_requests').push({
    _id: String(USER),
    status: 'requested',
    email: 'review@example.com',
  })
  docs('users')[0]!.deletedAt = new Date()
  await expect(
    updateDeletionRequest(String(USER), String(OTHER), {
      status: 'completed',
      evidence: 'All provider receipts verified.',
    }),
  ).rejects.toMatchObject({ code: 'account_not_erased' })
  collections.set('users', [])
  await updateDeletionRequest(String(USER), String(OTHER), {
    status: 'completed',
    evidence: 'All provider receipts verified.',
  })
  expect(docs('account_deletion_requests')[0]!.email).toBe('')
})

test('password setup needs email verification and never stores or returns plaintext', async () => {
  const input = { email: 'review@example.com', password: testPassword, code: '000000' }

  await expect(setPasswordWithEmailCode(input)).rejects.toThrow('Invalid OTP')
  expect(docs('users')[0]!.passwordHash).toBeUndefined()
  await setPasswordWithEmailCode({ ...input, code: '123456' })
  expect(docs('users')[0]!.passwordHash).toStartWith('$argon2id$')
  const result = await signInWithPassword(input)

  expect(result.id).toBe(String(USER))
  expect(JSON.stringify(result)).not.toContain('passwordHash')
  await expect(signInWithPassword({ ...input, password: wrongPassword })).rejects.toMatchObject({
    code: 'invalid_credentials',
  })
  await expect(
    signInWithPassword({ ...input, email: 'unknown@example.com' }),
  ).rejects.toMatchObject({ code: 'invalid_credentials' })
})

test('password attempts are bounded and deleted identities cannot authenticate', async () => {
  await setPasswordWithEmailCode({
    email: 'review@example.com',
    password: testPassword,
    code: '123456',
  })
  docs('users')[0]!.deletedAt = new Date()
  await expect(
    signInWithPassword({ email: 'review@example.com', password: testPassword }),
  ).rejects.toMatchObject({ code: 'invalid_credentials' })
  const counter = docs('password_login_attempts')[0]!

  counter.count = 10
  await expect(
    signInWithPassword({ email: 'review@example.com', password: testPassword }),
  ).rejects.toMatchObject({ code: 'login_rate_limited' })
})

useIdentity({
  authenticateToken: async (token: string) =>
    token === 'valid-session'
      ? { user: mapUser(docs('users')[0] as NuphosUserDoc), provider: 'nuphos', cacheHit: false }
      : null,
})

test('iOS AI requests require current saved consent, including after withdrawal', async () => {
  const app = new Hono().onError(errorHandler)

  app.use('*', requireAuth)
  app.post('/agent/chat', (c) => c.json({ ran: true }))
  app.get('/auth/me', (c) => c.json({ account: true }))
  app.put('/push/devices', (c) => c.json({ registered: true }))
  app.post('/agent/conversations/test/cancel-runtime', (c) => c.json({ cancelled: true }))
  const headers = {
    Authorization: 'Bearer valid-session',
    'x-nuphos-ai-consent-version': AI_CONSENT_VERSION,
  }

  expect((await app.request('/agent/chat', { method: 'POST', headers })).status).toBe(403)
  expect((await app.request('/auth/me', { headers })).status).toBe(200)
  expect((await app.request('/push/devices', { method: 'PUT', headers })).status).toBe(200)
  expect(
    (await app.request('/agent/conversations/test/cancel-runtime', { method: 'POST', headers }))
      .status,
  ).toBe(200)
  await saveAIConsent(String(USER), { version: AI_CONSENT_VERSION, accepted: true })
  expect((await app.request('/agent/chat', { method: 'POST', headers })).status).toBe(200)
  await saveAIConsent(String(USER), { version: AI_CONSENT_VERSION, accepted: false })
  expect((await app.request('/agent/chat', { method: 'POST', headers })).status).toBe(403)
  expect(
    (
      await app.request('/agent/chat', {
        method: 'POST',
        headers: { ...headers, Authorization: 'Bearer wrong' },
      })
    ).status,
  ).toBe(401)
})

// Shipped iOS 0.50.0 and Android 1.21.0 send 2026-09-28; any other value locks them out.
test('the consent version shipped clients send passes auth and can be saved', async () => {
  const app = new Hono().onError(errorHandler)

  app.use('*', requireAuth)
  app.post('/agent/chat', (c) => c.json({ ran: true }))
  const headers = {
    Authorization: 'Bearer valid-session',
    'x-nuphos-ai-consent-version': '2026-09-28',
  }

  await saveAIConsent(String(USER), { version: '2026-09-28', accepted: true })
  expect(await readAIConsent(String(USER))).toEqual({ version: '2026-09-28', accepted: true })
  expect((await app.request('/agent/chat', { method: 'POST', headers })).status).toBe(200)
})

// #4853: newer clients show the 2026-11-23 notice while shipped ones still show 2026-09-28.
test('both shown notices pass auth on their own consent and unknown ones are refused', async () => {
  const app = new Hono().onError(errorHandler)

  app.use('*', requireAuth)
  app.post('/agent/chat', (c) => c.json({ ran: true }))
  const chat = (version: string) =>
    app.request('/agent/chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-session', 'x-nuphos-ai-consent-version': version },
    })

  await saveAIConsent(String(USER), { version: '2026-09-28', accepted: true })
  expect((await chat('2026-09-28')).status).toBe(200)
  // Consent to the earlier notice does not cover the later one, so the new client asks again.
  expect((await chat('2026-11-23')).status).toBe(403)
  expect(await saveAIConsent(String(USER), { version: '2026-11-23', accepted: true })).toEqual({
    version: '2026-11-23',
    accepted: true,
  })
  expect((docs('users')[0] as NuphosUserDoc).aiConsent?.version).toBe('2026-11-23')
  expect((await chat('2026-11-23')).status).toBe(200)
  // The later notice covers the earlier one, so the old client keeps working.
  expect((await chat('2026-09-28')).status).toBe(200)
  expect((await chat('2026-12-31')).status).toBe(403)
  await expect(
    saveAIConsent(String(USER), { version: '2026-12-31', accepted: true }),
  ).rejects.toMatchObject({ code: 'invalid_consent' })
})

// Clients read which notice to show from GET /auth/ai-consent, so it answers in the version they send.
test('GET ai-consent answers for the notice the client shows', async () => {
  const { auth } = await import('@/routes/auth')
  const app = new Hono().onError(errorHandler).route('/auth', auth)
  const read = async (version?: string) =>
    (
      await app.request('/auth/ai-consent', {
        headers: {
          Authorization: 'Bearer valid-session',
          ...(version && { 'x-nuphos-ai-consent-version': version }),
        },
      })
    ).json()

  await saveAIConsent(String(USER), { version: '2026-09-28', accepted: true })
  expect(await read('2026-11-23')).toEqual({ version: '2026-11-23', accepted: false })
  expect(await read('2026-09-28')).toEqual({ version: '2026-09-28', accepted: true })
  // Shipped clients send no version and keep seeing 2026-09-28.
  expect(await read()).toEqual({ version: '2026-09-28', accepted: true })
  expect(await read('2026-12-31')).toEqual({ version: '2026-09-28', accepted: true })
  await saveAIConsent(String(USER), { version: '2026-11-23', accepted: true })
  expect(await read('2026-11-23')).toEqual({ version: '2026-11-23', accepted: true })
  expect(await read()).toEqual({ version: '2026-09-28', accepted: true })
  await saveAIConsent(String(USER), { version: '2026-09-28', accepted: false })
  expect(await read('2026-11-23')).toEqual({
    version: '2026-11-23',
    accepted: false,
    declined: true,
  })
})

test('the account routes read or write their own record', async () => {
  const { auth } = await import('@/routes/auth')
  const app = new Hono().onError(errorHandler).route('/auth', auth)
  const send = async (path: string, method = 'GET', body?: unknown) =>
    (
      await app.request(`/auth/${path}`, {
        method,
        headers: { Authorization: 'Bearer valid-session', 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
    ).json()
  const consent = { version: '2026-09-28', accepted: true }

  expect(await send('me')).toMatchObject({ id: String(USER) })
  expect(await send('ai-consent', 'PUT', consent)).toEqual(consent)
  expect(await readAIConsent(String(USER))).toEqual(consent)

  const credentials = { email: 'review@example.com', password: testPassword }

  await send('password/set', 'POST', { ...credentials, code: '123456' })
  expect(await send('password/sign-in', 'POST', credentials)).toMatchObject({
    user: { id: String(USER) },
  })

  // Reading asks for nothing to be deleted; only posting does.
  expect(await send('account-deletion')).toEqual({ request: null })
  expect(docs('account_deletion_requests')).toHaveLength(0)
  expect(
    await send('account-deletion', 'POST', { confirmation: 'DELETE', password: testPassword }),
  ).toMatchObject({ request: { status: 'requested' } })
  expect(docs('account_deletion_requests')).toHaveLength(1)
})

test('password reset revokes earlier sessions and CLI tokens', async () => {
  const oldSession = await createUserSession(String(USER))

  docs('cli_tokens').push({ _id: new ObjectId(), userId: String(USER), kind: 'personal' })

  await setPasswordWithEmailCode({
    email: 'review@example.com',
    password: testPassword,
    code: '123456',
  })

  expect(await realIdentity.authenticateToken(oldSession)).toBeNull()
  expect(docs('user_sessions')).toHaveLength(0)
  expect(docs('cli_tokens')).toHaveLength(0)
  expect(
    (await realIdentity.authenticateToken(await createUserSession(String(USER))))?.user.id,
  ).toBe(String(USER))
})

test('a session authenticates until it is revoked, and only it carries a session id', async () => {
  const token = await createUserSession(String(USER), { ip: '203.0.113.9', userAgent: 'test' })

  expect(token).toStartWith('nus_')
  expect(JSON.stringify(docs('user_sessions'))).not.toContain(token)
  const signedIn = await realIdentity.authenticateToken(token)

  expect(signedIn?.user.id).toBe(String(USER))
  expect(signedIn?.sessionId).toBe(String(docs('user_sessions')[0]!._id))
  expect(await revokeUserSession(String(OTHER), signedIn!.sessionId!)).toBe(false)
  expect(await revokeUserSession(String(USER), signedIn!.sessionId!)).toBe(true)
  expect(await realIdentity.authenticateToken(token)).toBeNull()
})

test('checking a session without using it leaves its idle window alone', async () => {
  const token = await createUserSession(String(USER))
  const session = docs('user_sessions')[0]!
  const lastUsedAt = new Date(Date.now() - 10 * 60_000)

  session.lastUsedAt = lastUsedAt
  const { expiresAt } = session

  expect(await realIdentity.authenticateToken(token, false)).not.toBeNull()
  const stamps = () => [session.lastUsedAt.getTime(), session.expiresAt.getTime()]

  expect(stamps()).toEqual([lastUsedAt.getTime(), expiresAt.getTime()])
  expect(await realIdentity.authenticateToken(token)).not.toBeNull()
  expect(stamps()).not.toEqual([lastUsedAt.getTime(), expiresAt.getTime()])
})

test('a session remembers where it came from, and signing out the others keeps this one', async () => {
  const here = await createUserSession(String(USER), {
    ip: '203.0.113.9',
    city: 'Taipei',
    country: 'TW',
    client: 'nuphos-desktop/1.0.0',
  })

  await createUserSession(String(USER), { ip: '198.51.100.7' })
  const current = (await realIdentity.authenticateToken(here))!.sessionId!
  const listed = await listUserSessions(String(USER), current)

  expect(listed.find((s) => s.current)).toMatchObject({
    ip: '203.0.113.9',
    city: 'Taipei',
    country: 'TW',
    client: 'nuphos-desktop/1.0.0',
  })
  expect(await revokeOtherUserSessions(String(USER), current)).toBe(1)
  expect(docs('user_sessions')).toHaveLength(1)
  expect(await realIdentity.authenticateToken(here)).not.toBeNull()
})

test('ending a session or a CLI token asks the computers it may have connected to check again', async () => {
  const heard: string[] = []
  const stop = await tunnelBus().subscribe(holderChannel(String(USER), 'd1'), (raw) => {
    heard.push(raw)
  })

  docs('agent_devices').push({ userId: String(USER), deviceId: 'd1' })
  try {
    const token = await createUserSession(String(USER))
    const session = (await realIdentity.authenticateToken(token))!.sessionId!

    await revokeUserSession(String(USER), session)
    await revokeAllUserSessions(String(USER))
    await revokeAllCliTokens(String(USER))
    expect(heard).toEqual(Array(3).fill(JSON.stringify({ t: 'recheck' })))
  } finally {
    stop()
  }
})

test('an expired session is refused', async () => {
  const token = await createUserSession(String(USER))

  docs('user_sessions')[0]!.expiresAt = new Date(Date.now() - 1)
  expect(await realIdentity.authenticateToken(token)).toBeNull()
})

test('a backend-signed run JWT authenticates nothing, whatever its lifetime', async () => {
  for (const lifetime of [60, 8 * 60 * 60, 24 * 60 * 60, 30 * 24 * 60 * 60])
    expect(await realIdentity.authenticateToken(legacyRunJwt(String(USER), lifetime))).toBeNull()
  expect(
    (await realIdentity.authenticateToken(await createUserSession(String(USER))))?.user.id,
  ).toBe(String(USER))
})

test('deletion can use the account password without access to the email inbox', async () => {
  await setPasswordWithEmailCode({
    email: 'review@example.com',
    password: testPassword,
    code: '123456',
  })
  const user = mapUser(docs('users')[0] as NuphosUserDoc)

  await expect(
    requestAccountDeletion(user, { confirmation: 'DELETE', password: wrongPassword }),
  ).rejects.toMatchObject({ code: 'invalid_credentials' })
  expect((await getDeletionRequest(user.id)).request).toBeNull()
  docs('personal_credentials').push({ _id: new ObjectId(), userId: user.id, provider: 'github' })
  const result = await requestAccountDeletion(user, {
    confirmation: 'DELETE',
    password: testPassword,
  })

  expect(result.request?.status).toBe('requested')
  expect(otpValid).toBe(false)
  // The member's own GitHub / Linear grants stop working right away.
  expect(docs('personal_credentials')).toHaveLength(0)
})

test('password sign-in is bounded per IP, not per email', async () => {
  // An attacker who rotates addresses cannot exhaust the shared Argon2 pool.
  // The IP quota is the gate that stops a flood of unknown emails from
  // returning 429 login_busy for legitimate users. The IP gate runs before any
  // Mongo write, so a limited IP never leaves a per-email attempt behind.
  const ip = '1.2.3.4'
  const ipKey = `password-login:ip:${sha256Hex(ip)}`

  setRateLimit({
    consumeQuota: (window: QuotaWindow) => {
      calls.push(window)

      return Promise.resolve('limited')
    },
  })

  await expect(
    signInWithPassword({ email: 'victim@example.com', password: testPassword }, ip),
  ).rejects.toMatchObject({ code: 'login_busy' })
  expect(calls).toHaveLength(1)
  expect(calls[0]!.key).toBe(ipKey)
  expect(calls[0]!.limit).toBe(30)
  expect(calls[0]!.windowSeconds).toBe(15 * 60)
  // The IP quota fires before the per-email Mongo upsert: no attempt is
  // recorded, so the counter stays empty.
  expect(docs('password_login_attempts')).toHaveLength(0)

  // Rotating the email address does not reset the IP cap, and every call still
  // uses the same IP-keyed window.
  calls.length = 0
  await expect(
    signInWithPassword({ email: 'attacker-2@example.com', password: testPassword }, ip),
  ).rejects.toMatchObject({ code: 'login_busy' })
  expect(calls).toHaveLength(1)
  expect(calls[0]!.key).toBe(ipKey)
  expect(calls[0]!.limit).toBe(30)
  expect(calls[0]!.windowSeconds).toBe(15 * 60)
  expect(docs('password_login_attempts')).toHaveLength(0)

  // A different IP is not limited by this window: it has one of its own, empty,
  // so the real failure is the wrong password, not a 429. Drop back to the
  // recording file-level base.
  calls.length = 0
  setRateLimit()
  await expect(
    signInWithPassword({ email: 'victim@example.com', password: wrongPassword }, '5.6.7.8'),
  ).rejects.toMatchObject({ code: 'invalid_credentials' })
  expect(calls).toHaveLength(1)
  expect(calls[0]!.key).toBe(`password-login:ip:${sha256Hex('5.6.7.8')}`)
  expect(calls[0]!.limit).toBe(30)
  expect(calls[0]!.windowSeconds).toBe(15 * 60)
})

test('password sign-in keys the IP quota per client IP, so one client cannot spend another’s', async () => {
  const limitedIp = '1.2.3.4'
  const limitedKey = `password-login:ip:${sha256Hex(limitedIp)}`

  setRateLimit({
    consumeQuota: (window: QuotaWindow) => {
      calls.push(window)

      // Only the first client has spent its window.
      return Promise.resolve(window.key === limitedKey ? 'limited' : 'unavailable')
    },
  })

  try {
    await expect(
      signInWithPassword({ email: 'victim@example.com', password: wrongPassword }, limitedIp),
    ).rejects.toMatchObject({ code: 'login_busy' })

    // The second client has its own bucket and reaches the real password check.
    await expect(
      signInWithPassword({ email: 'victim@example.com', password: wrongPassword }, '5.6.7.8'),
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  } finally {
    setRateLimit()
  }

  expect(calls.map((window) => window.key)).toEqual([
    limitedKey,
    `password-login:ip:${sha256Hex('5.6.7.8')}`,
  ])
})

test('password sign-in without a usable client IP skips the IP quota', async () => {
  // No usable address, which is what request-origin.ts yields for a request
  // whose source has none (see its own tests). There is no honest key, so
  // nothing is charged to a shared "unknown" bucket that would throttle every
  // IP-less caller together.
  for (const ip of [undefined, '']) {
    await expect(
      signInWithPassword({ email: 'review@example.com', password: wrongPassword }, ip),
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  }

  expect(calls).toHaveLength(0)
  // The per-email limit still counts both attempts.
  expect(docs('password_login_attempts')[0]!.count).toBe(2)
})

test('rotating CF-Connecting-IP does not buy a second bucket for password sign-in', async () => {
  const peer = '203.0.113.7'
  const key = `password-login:ip:${sha256Hex(peer)}`

  setRateLimit({
    consumeQuota: (window: QuotaWindow) => {
      calls.push(window)

      return Promise.resolve('allowed')
    },
  })

  try {
    // Each attempt forges a different Cloudflare address — the whole bypass,
    // since a caller that reaches the backend directly writes that header. The
    // route reads the connection's peer instead, so both attempts are one
    // client: same key, same window.
    for (const forged of ['192.0.2.10', '192.0.2.20']) {
      const ip = clientIp(contextWithPeer({ 'CF-Connecting-IP': forged }, peer))

      expect(ip).toBe(peer)
      await expect(
        signInWithPassword({ email: 'victim@example.com', password: wrongPassword }, ip),
      ).rejects.toMatchObject({ code: 'invalid_credentials' })
    }
  } finally {
    setRateLimit()
  }

  expect(calls.map((window) => window.key)).toEqual([key, key])
  expect(calls.map((window) => window.limit)).toEqual([30, 30])
})
