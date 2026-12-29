import { createHash } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { consumeLocal, consumeQuota } from '@/lib/download-handoff-rate-limit'
import { verifyEmailOtp } from '@/lib/email-otp'
import { AppError } from '@/lib/errors'
import { signInTime } from '@/lib/identity/auth'
import { revokeAllCliTokens } from '@/lib/identity/cli-tokens'
import { revokeAllUserSessions } from '@/lib/identity/sessions'
import { mapUser, users } from '@/lib/identity/shared'
import { sha256Hex } from '@/lib/journal/hashing'
import { revokeAllMcpOAuthGrants } from '@/lib/oauth/connections'
import { clientIp } from '@/lib/request-origin'

import type { Context } from 'hono'

const attempts = () =>
  db().collection<{ _id: string; count: number; expiresAt: Date }>('password_login_attempts')
const WINDOW_MS = 15 * 60 * 1000
// Per-IP attempt cap. Email-otp uses the same primitive for its IP quota, so
// this is the same shape: a Redis window that survives across replicas.
const IP_LIMIT = 30
const IP_WINDOW_SECONDS = 15 * 60
let activePasswordWork = 0

// Bound Argon2 memory/CPU even when an attacker rotates email addresses.
async function passwordWork<T>(work: () => Promise<T>): Promise<T> {
  if (activePasswordWork >= 4)
    throw new AppError(429, 'login_busy', 'Sign-in is busy. Please try again shortly')
  activePasswordWork++
  try {
    return await work()
  } finally {
    activePasswordWork--
  }
}

export async function setupPasswordIndexes() {
  await attempts().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
}

function credentials(input: unknown) {
  const body = input as { email?: unknown; password?: unknown } | null
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = typeof body?.password === 'string' ? body.password : ''

  if (!email || email.length > 254 || password.length < 12 || password.length > 128) {
    throw new AppError(
      400,
      'invalid_credentials',
      'Enter an email and a password of 12 to 128 characters',
    )
  }

  return { email, password }
}

async function admit(email: string, ip: string | undefined) {
  // IP quota first: it is the only thing that survives an attacker rotating
  // addresses, and it costs no Mongo write.
  //
  // Without a usable client IP there is no honest key, so skip the quota: a
  // shared "unknown" bucket would throttle every such caller together.
  if (ip) {
    const window = {
      key: `password-login:ip:${sha256Hex(ip)}`,
      limit: IP_LIMIT,
      windowSeconds: IP_WINDOW_SECONDS,
    }
    const quota = await consumeQuota(window)
    // Redis configured but not answering reads as 'unavailable', and unlike
    // email-otp this path does not fail open on it. Argon2 is the scarce
    // resource here: with no cap one caller rotating addresses holds the work
    // pool until the global cap answers 429 login_busy to everybody, which is
    // the denial the quota exists to prevent. The fallback is the in-process
    // window the backend already counts when Redis is not configured, so an
    // outage costs a replica its shared count, not its quota: 30 attempts per
    // address per 15 minutes, and the local dev stack stays exempt inside it.
    const enforced = quota === 'unavailable' ? consumeLocal([window]) : quota

    if (enforced === 'limited') {
      throw new AppError(429, 'login_busy', 'Sign-in is busy. Please try again shortly')
    }
  }

  const bucket = Math.floor(Date.now() / WINDOW_MS)
  const key = createHash('sha256')
    .update(`${email}:${String(bucket)}`)
    .digest('hex')
  const result = await attempts().findOneAndUpdate(
    { _id: key },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucket + 2) * WINDOW_MS) } },
    { upsert: true, returnDocument: 'after' },
  )

  if (!result || result.count > 10) {
    throw new AppError(
      429,
      'login_rate_limited',
      'Too many attempts. Try again in 15 minutes or use an email code',
    )
  }
}

/** The HTTP entry point: take the body and the client IP straight off the request. */
export async function signInFromRequest(c: Context) {
  const input: unknown = await c.req.json().catch(() => null)
  const signedInAt = signInTime()

  return { user: await signInWithPassword(input, clientIp(c)), signedInAt }
}

export async function signInWithPassword(input: unknown, ip?: string) {
  const { email, password } = credentials(input)

  await admit(email, ip)
  const user = await users().findOne({ email, deletedAt: { $exists: false } })
  // Verify an equivalent hash even for an unknown email. No account-enumeration
  // distinction in either the response or password hashing work.
  const hash = user?.passwordHash ?? (await dummyHash)
  const valid = await passwordWork(() => Bun.password.verify(password, hash))

  if (!user?.passwordHash || !valid) {
    throw new AppError(401, 'invalid_credentials', 'Incorrect email or password')
  }

  return mapUser(user)
}

const dummyHash = Bun.password.hash('not-a-real-account-password-32', { algorithm: 'argon2id' })

/** Anyone can set/reset their password, but only after proving email ownership. */
export async function setPasswordWithEmailCode(input: unknown) {
  const { email, password } = credentials(input)
  const code = (input as { code?: unknown }).code

  if (typeof code !== 'string')
    throw new AppError(400, 'invalid_code', 'Enter the email verification code')
  const user = await verifyEmailOtp(email, code)
  const passwordHash = await passwordWork(() =>
    Bun.password.hash(password, { algorithm: 'argon2id' }),
  )
  const signedInAt = new Date()
  const result = await users().updateOne(
    { _id: new ObjectId(user.id), deletedAt: { $exists: false } },
    {
      $set: {
        passwordHash,
        sessionsInvalidBefore: Math.floor(signedInAt.getTime() / 1000),
        updatedAt: signedInAt,
      },
    },
  )

  if (!result.matchedCount)
    throw new AppError(401, 'unauthorized', 'Account is no longer available')

  await signOutEverywhere(user.id)

  // The session this starts is dated at this reset, so a later one ends it.
  return { user, signedInAt }
}

/**
 * After `sessionsInvalidBefore` moves, which already refuses every credential
 * issued before it: deleting them also drops them from the user's lists of
 * signed-in devices, CLI tokens and connected apps.
 */
export async function signOutEverywhere(userId: string): Promise<void> {
  await Promise.all([
    revokeAllUserSessions(userId),
    revokeAllCliTokens(userId),
    revokeAllMcpOAuthGrants(userId),
    // A passkey still being added is dropped with them.
    users().updateOne({ _id: new ObjectId(userId) }, { $unset: { passkeyChallenge: '' } }),
  ])
}
