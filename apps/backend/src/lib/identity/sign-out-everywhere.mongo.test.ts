// "Sign out everywhere" compares a credential's date with the reset. A credential
// issued after it, on a sign-in or approval checked before it, carries the date
// of that check.
import { randomBytes } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { AppError, errorHandler } from '@/lib/errors'
import { useEmailOtp } from '@/lib/test/doubles/email-otp'

// Seals the authenticator secret, as in mfa.test.ts.
process.env.LINODE_BYOK_ENCRYPTION_KEY ??= 'a'.repeat(64)

const { redeemDeviceJoinToken, issueDeviceJoinToken } =
  await import('@/lib/agent/devices/join-tokens')
const { agentDevices } = await import('@/lib/agent/devices/store')
const { closeDb, connectDb, db } = await import('@/lib/db')
const { authenticateToken, signInWithVerifiedEmail } = await import('@/lib/identity')
const { authenticateCliToken, cliTokens, mintCliToken } = await import('@/lib/identity/cli-tokens')
const { pollDeviceLogin, startDeviceLogin } = await import('@/lib/identity/device-login')
const mfa = await import('@/lib/identity/mfa')
const { createMfaChallenge, verifyMfaChallenge } = await import('@/lib/identity/mfa-challenge')
const { base32Decode, totpCode } = await import('@/lib/identity/mfa-codes')
const { signOutEverywhere } = await import('@/lib/identity/password')
const { createUserSession, userSessions } = await import('@/lib/identity/sessions')
const { users } = await import('@/lib/identity/shared')
const native = await import('@/lib/native-auth')
const store = await import('@/lib/oauth/store')
const { auth } = await import('@/routes/auth')
const { oauthRoutes } = await import('@/routes/oauth')
const { createCliAuthRoutes } = await import('@/routes/cli-auth')
const { createDeviceApproval } = await import('@/routes/device-approval')

const EMAIL = `signout-${randomBytes(4).toString('hex')}@example.com`

/** As `signInTime()` dates a check, so this file also runs against code without it. */
const checkedNow = () => new Date(Date.now() - 1000)
const OTP = '123456'

useEmailOtp({
  requestEmailOtp: async () => {},
  verifyEmailOtp: async (email: string, code: string) => {
    if (email !== EMAIL || code !== OTP) throw new AppError(400, 'invalid_code', 'Incorrect code')

    return signInWithVerifiedEmail(email)
  },
})

let userId = ''

/** What a password reset does to the account. */
async function reset() {
  await users().updateOne(
    { _id: new ObjectId(userId) },
    { $set: { sessionsInvalidBefore: Math.floor(Date.now() / 1000) } },
  )
  await signOutEverywhere(userId)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('sign out everywhere', () => {
  beforeAll(connectDb)

  beforeEach(async () => {
    await users().deleteMany({ email: EMAIL })
    userId = (await signInWithVerifiedEmail(EMAIL)).id
  })

  afterAll(async () => {
    await users().deleteMany({ email: EMAIL })
    await closeDb()
  })

  test('ends a terminal sign-in approved before it and collected after it', async () => {
    const session = await createUserSession(userId)
    const login = await startDeviceLogin({ clientName: 'laptop' })
    const app = new Hono()
      .onError(errorHandler)
      .route('/device', createDeviceApproval(async () => true).mount())
    const approved = await app.request('/device', {
      method: 'POST',
      headers: { Cookie: `__Host-nuphos-social=${session}` },
      body: new URLSearchParams({ code: login.userCode, decision: 'approve' }),
    })

    expect(approved.status).toBe(200)
    await reset()

    expect((await pollDeviceLogin(login.deviceCode)).status).toBe('expired')
    expect(await cliTokens().countDocuments({ userId })).toBe(0)
  })

  test('ends an app handoff completed before it and redeemed after it', async () => {
    const verifier = randomBytes(32).toString('base64url')
    const { handle } = await native.registerNativeSession({
      redirectUri: 'http://127.0.0.1:41999/callback',
      codeChallenge: new Bun.CryptoHasher('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
    })
    const completed = await native.completeNativeSession(handle, userId, checkedNow())

    await reset()

    await expect(
      native.redeemNativeSession(handle, verifier, completed!.deliveryCode),
    ).rejects.toMatchObject({ code: 'invalid_handle' })
  })

  test('ends a sign-in still waiting for its two-factor code', async () => {
    const { secret } = await mfa.startTotpSetup(userId)
    const key = base32Decode(secret)
    const step = Math.floor(Date.now() / 30_000)

    await mfa.confirmTotpSetup(userId, totpCode(key, step))
    const mfaToken = await createMfaChallenge(userId, false, checkedNow())

    await reset()

    await expect(verifyMfaChallenge(mfaToken, totpCode(key, step + 1))).rejects.toMatchObject({
      code: 'mfa_challenge_expired',
    })
  })

  test('ends what a request that was checked before it issues afterwards', async () => {
    const signedInAt = checkedNow()

    await reset()

    const session = await createUserSession(userId, {}, signedInAt)
    const { token } = await mintCliToken({ kind: 'personal', userId, name: 'late', signedInAt })
    const join = await issueDeviceJoinToken(userId, { signedInAt })

    expect(await authenticateToken(session)).toBeNull()
    expect(await authenticateCliToken(token)).toBeNull()
    expect(await redeemDeviceJoinToken(join.token, { label: 'box', platform: 'linux' })).toBeNull()
  })

  test('a terminal approval is dated by the check of the request that made it', async () => {
    const session = await createUserSession(userId)
    const login = await startDeviceLogin({ clientName: 'laptop' })
    const app = new Hono().onError(errorHandler).route(
      '/auth',
      createCliAuthRoutes(async () => true),
    )
    const before = Date.now()
    const response = await app.request('/auth/device/approve', {
      method: 'POST',
      headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userCode: login.userCode, decision: 'personal' }),
    })

    expect(response.status).toBe(200)
    expect((await pollDeviceLogin(login.deviceCode)).status).toBe('approved')
    expect((await cliTokens().findOne({ userId }))!.createdAt.getTime()).toBeLessThan(before)
  })

  test('a joined device is dated by its join token, so a later reset ends it', async () => {
    const join = await issueDeviceJoinToken(userId, {
      signedInAt: new Date(Date.now() - 60_000),
    })
    const joined = await redeemDeviceJoinToken(join.token, { label: 'box', platform: 'linux' })
    const device = await agentDevices().findOne({ deviceId: joined!.deviceId })

    expect(device!.credentialIssuedAt!.getTime()).toBeLessThan(Date.now() - 50_000)
    await agentDevices().deleteOne({ deviceId: joined!.deviceId })
  })

  test('a consent waiting for its second factor is dated from before its first', async () => {
    const { secret } = await mfa.startTotpSetup(userId)
    const key = base32Decode(secret)

    await mfa.confirmTotpSetup(userId, totpCode(key, Math.floor(Date.now() / 30_000)))
    const redirectUri = 'http://127.0.0.1:33418/callback'
    const client = await store.registerClient({
      clientName: 'Test client',
      redirectUris: [redirectUri],
      scope: 'mcp',
    })
    const params = {
      response_type: 'code',
      client_id: client._id,
      redirect_uri: redirectUri,
      scope: 'mcp',
      code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
    }
    // Signed in long enough ago that consenting asks for the second factor again.
    const session = await createUserSession(userId, {}, new Date(Date.now() - 3_600_000))
    const headers = { Cookie: `nuphos_token=${session}` }
    const page = await oauthRoutes.request(`/authorize?${new URLSearchParams(params)}`, { headers })
    const consentToken = /name="consent_token" value="([^"]+)"/.exec(await page.text())![1]!
    const challenges = db().collection<{ userId: string; signedInAt: Date }>('mfa_challenges')

    for (const factor of [{ consent_token: consentToken }, { email: EMAIL, code: OTP }]) {
      await challenges.deleteMany({ userId })
      const before = Date.now()
      const response = await oauthRoutes.request('/authorize', {
        method: 'POST',
        headers: 'consent_token' in factor ? headers : {},
        body: new URLSearchParams(Object.entries({ ...params, ...factor })),
      })

      expect(await response.text()).toContain('name="mfa_token"')
      expect((await challenges.findOne({ userId }))!.signedInAt.getTime()).toBeLessThan(before)
    }
    await store.mcpOAuthClients().deleteOne({ _id: client._id })
  })

  test('a password setup session is dated at its reset, so a later reset ends it', async () => {
    const response = await auth.request('/password/set', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: 'a new password 123', code: OTP }),
    })

    expect(response.status).toBe(200)
    const session = await userSessions().findOne({ userId })
    const user = await users().findOne({ _id: new ObjectId(userId) })

    expect(session!.createdAt.getTime()).toBeLessThanOrEqual(user!.updatedAt!.getTime())
  })
})
