// `nuphos login` end to end over the real routes and a real database: the
// terminal asks, a person approves on the page this server renders, and the
// terminal's next poll gets its token.
import { randomBytes } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'

// Seals the authenticator secret, as in mfa.test.ts.
process.env.LINODE_BYOK_ENCRYPTION_KEY ??= 'a'.repeat(64)

const { closeDb, connectDb } = await import('@/lib/db')
const { signInWithVerifiedEmail } = await import('@/lib/identity')
const { cliTokens } = await import('@/lib/identity/cli-tokens')
const { pollDeviceLogin, startDeviceLogin } = await import('@/lib/identity/device-login')
const mfa = await import('@/lib/identity/mfa')
const { base32Decode, totpCode } = await import('@/lib/identity/mfa-codes')
const { createUserSession, userSessions } = await import('@/lib/identity/sessions')
const { users } = await import('@/lib/identity/shared')
const { createDeviceApproval } = await import('@/routes/device-approval')

const EMAIL = `device-${randomBytes(4).toString('hex')}@example.com`
const ASKS = 'name="mfa_code"'
const app = new Hono()
  .onError(errorHandler)
  .route('/device', createDeviceApproval(async () => true).mount())

let userId = ''
let session = ''

const signedInAgo = (minutes: number) =>
  userSessions().updateMany(
    { userId },
    { $set: { createdAt: new Date(Date.now() - minutes * 60_000) } },
  )

async function press(fields: Record<string, string>) {
  const response = await app.request('/device', {
    method: 'POST',
    headers: { Cookie: `__Host-nuphos-social=${session}` },
    body: new URLSearchParams(fields),
  })

  return { status: response.status, body: await response.text() }
}

/** Turns two-factor on; returns recovery codes and the next authenticator code. */
async function enableMfa() {
  const { secret } = await mfa.startTotpSetup(userId)
  const key = base32Decode(secret)
  const step = Math.floor(Date.now() / 30_000)
  const { recoveryCodes } = await mfa.confirmTotpSetup(userId, totpCode(key, step))

  return { recoveryCodes, nextCode: totpCode(key, step + 1) }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('approving a terminal on the server page', () => {
  beforeAll(connectDb)

  beforeEach(async () => {
    await users().deleteMany({ email: EMAIL })
    userId = (await signInWithVerifiedEmail(EMAIL)).id
    session = await createUserSession(userId)
  })

  afterAll(async () => {
    await users().deleteMany({ email: EMAIL })
    await closeDb()
  })

  test('an older sign-in with two-factor on enters a code and the terminal signs in', async () => {
    const { nextCode, recoveryCodes } = await enableMfa()
    const first = await startDeviceLogin({ clientName: 'laptop' })

    await signedInAgo(11)
    const asked = await press({ code: first.userCode, decision: 'approve' })

    expect(asked.status).toBe(200)
    expect(asked.body).toContain(ASKS)
    // The page goes on with the same terminal code.
    expect(asked.body).toContain(`name="code" value="${first.userCode}"`)
    const wrong = await press({ code: first.userCode, decision: 'approve', mfa_code: '000000' })

    expect(wrong.status).toBe(400)
    expect(wrong.body).toContain('That code is not valid')
    expect(wrong.body).toContain(ASKS)
    expect(await cliTokens().countDocuments({ userId })).toBe(0)

    const approved = await press({ code: first.userCode, decision: 'approve', mfa_code: nextCode })

    expect(approved.body).toContain('Approved')
    expect(await pollDeviceLogin(first.deviceCode)).toMatchObject({ status: 'approved' })

    // That check counts for the session, so a second terminal is not asked again.
    const second = await startDeviceLogin({ clientName: 'desktop' })

    expect((await press({ code: second.userCode, decision: 'approve' })).body).toContain('Approved')

    // A recovery code works too.
    await userSessions().updateMany({ userId }, { $unset: { verifiedAt: '' } })
    const third = await startDeviceLogin({ clientName: 'server' })
    const fields = { code: third.userCode, decision: 'approve', mfa_code: recoveryCodes[0]! }

    expect((await press(fields)).body).toContain('Approved')
  })

  test('denying never asks', async () => {
    await enableMfa()
    await signedInAgo(11)
    const { deviceCode, userCode } = await startDeviceLogin({ clientName: 'laptop' })

    expect((await press({ code: userCode, decision: 'deny' })).body).toContain('Denied')
    expect(await pollDeviceLogin(deviceCode)).toEqual({ status: 'denied' })
  })

  test('nor does a recent sign-in, or an account without two-factor', async () => {
    const start = () => startDeviceLogin({ clientName: 'laptop' })

    await signedInAgo(60)
    const without = await press({ code: (await start()).userCode, decision: 'approve' })

    expect(without.body).toContain('Approved')
    await enableMfa()
    await signedInAgo(1)
    const recent = await press({ code: (await start()).userCode, decision: 'approve' })

    expect(recent.body).toContain('Approved')
  })
})
