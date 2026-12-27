// End to end over the real OAuth and MCP routes and a real database: an MCP
// client's grant asks for the same factors as a sign-in, and ends when the
// account is deleted or signed out everywhere. Only the email code is stood in.
import { createHash, randomBytes } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'
import { useEmailOtp } from '@/lib/test/doubles/email-otp'

// Seals the authenticator secret, as in mfa.test.ts.
process.env.LINODE_BYOK_ENCRYPTION_KEY ??= 'a'.repeat(64)

const { closeDb, connectDb } = await import('@/lib/db')
const { signInWithVerifiedEmail } = await import('@/lib/identity')
const mfa = await import('@/lib/identity/mfa')
const { base32Decode, totpCode } = await import('@/lib/identity/mfa-codes')
const { setPasswordWithEmailCode } = await import('@/lib/identity/password')
const { createUserSession, userSessions } = await import('@/lib/identity/sessions')
const { users } = await import('@/lib/identity/shared')
const store = await import('@/lib/oauth/store')
const { mcp } = await import('@/routes/mcp')
const { oauthRoutes } = await import('@/routes/oauth')

const EMAIL = `oauth-${randomBytes(4).toString('hex')}@example.com`
const OTP = '123456'
const REDIRECT = 'http://127.0.0.1:33418/callback'
const verifier = randomBytes(32).toString('base64url')
const codeChallenge = createHash('sha256').update(verifier).digest('base64url')

useEmailOtp({
  requestEmailOtp: async () => {},
  verifyEmailOtp: async (email: string, code: string) => {
    if (email !== EMAIL || code !== OTP) throw new AppError(400, 'invalid_code', 'Incorrect code')

    const user = await signInWithVerifiedEmail(email)

    await whileVerifying?.()

    return user
  },
})

let clientId = ''
let userId = ''
/** Runs while an approval is still checking who is approving. */
let whileVerifying: (() => Promise<unknown>) | undefined
let recoveryCodes: string[] = []
let totpSecret = ''

const authorizeParams = (fields: Record<string, string> = {}) =>
  new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    state: 'state-1',
    scope: 'mcp',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    ...fields,
  })

const authorize = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
  oauthRoutes.request('/authorize', { method: 'POST', headers, body: authorizeParams(fields) })

/** What the browser of someone signed in `minutesAgo` gets on pressing Authorize. */
async function consentAfter(minutesAgo: number) {
  const headers = { Cookie: `nuphos_token=${await createUserSession(userId)}` }

  await userSessions().updateMany(
    { userId },
    { $set: { createdAt: new Date(Date.now() - minutesAgo * 60_000) } },
  )
  const page = await oauthRoutes.request(`/authorize?${authorizeParams()}`, { headers })
  const consentToken = /name="consent_token" value="([^"]+)"/.exec(await page.text())![1]!

  return authorize({ consent_token: consentToken }, headers)
}

const tokenRequest = (fields: Record<string, string>) =>
  oauthRoutes.request('/token', { method: 'POST', body: new URLSearchParams(fields) })

const exchange = (code: string) =>
  tokenRequest({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  })

const refresh = (refreshToken: string) =>
  tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })

const ping = (accessToken: string) =>
  mcp.request('/', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })

function codeFrom(response: Response): string {
  expect(response.status).toBe(302)
  const url = new URL(response.headers.get('Location')!)

  expect(`${url.origin}${url.pathname}`).toBe(REDIRECT)
  expect(url.searchParams.get('state')).toBe('state-1')

  return url.searchParams.get('code')!
}

async function mfaTokenFrom(response: Response): Promise<string> {
  expect(response.headers.get('Location')).toBeNull()
  const token = /name="mfa_token" value="([^"]+)"/.exec(await response.text())?.[1]

  expect(token).toBeTruthy()

  return token!
}

const grantsHeld = async () =>
  (await store.mcpAuthCodes().countDocuments({ userId })) +
  (await store.mcpRefreshTokens().countDocuments({ userId }))

/** An authenticator code no earlier sign-in used: each step is accepted once. */
let lastStep = 0
const nextTotp = () => {
  lastStep = Math.max(lastStep + 1, Math.floor(Date.now() / 30_000) + 1)

  return totpCode(base32Decode(totpSecret), lastStep)
}

async function enableMfa() {
  const { secret } = await mfa.startTotpSetup(userId)

  totpSecret = secret
  lastStep = Math.floor(Date.now() / 30_000)
  recoveryCodes = (await mfa.confirmTotpSetup(userId, totpCode(base32Decode(secret), lastStep)))
    .recoveryCodes
}

/** One finished authorization: its tokens, plus a second code not yet exchanged. */
async function connect() {
  const code = async () => {
    const response = await authorize({ email: EMAIL, code: OTP })

    if (response.status === 302) return codeFrom(response)

    return codeFrom(
      await authorize({ mfa_token: await mfaTokenFrom(response), mfa_code: recoveryCodes.pop()! }),
    )
  }
  const tokens = (await (await exchange(await code())).json()) as {
    access_token: string
    refresh_token: string
  }

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    pendingCode: await code(),
  }
}

/** `sessionsInvalidBefore` has one-second precision, like a token's `iat`. */
const nextSecond = () => Bun.sleep(1100)

const signOutEverywhereAt = (second: number) =>
  users().updateOne({ _id: new ObjectId(userId) }, { $set: { sessionsInvalidBefore: second } })

const thisSecond = () => Math.floor(Date.now() / 1000)

type Tokens = { access_token: string; refresh_token: string }

async function expectRefused(grant: Awaited<ReturnType<typeof connect>>) {
  const mcpResponse = await ping(grant.accessToken)

  expect(mcpResponse.status).toBe(401)
  expect(await mcpResponse.json()).toMatchObject({ error: 'invalid_token' })
  for (const response of [await refresh(grant.refreshToken), await exchange(grant.pendingCode)]) {
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('MCP OAuth and the account behind it', () => {
  beforeAll(async () => {
    await connectDb()
    await store.setupMcpOAuthIndexes()
    clientId = (
      await store.registerClient({
        clientName: 'Test client',
        redirectUris: [REDIRECT],
        scope: 'mcp',
      })
    )._id
  })

  beforeEach(async () => {
    await users().deleteMany({ email: EMAIL })
    userId = (await signInWithVerifiedEmail(EMAIL)).id
    await store.mcpAuthCodes().deleteMany({ userId })
    await store.mcpRefreshTokens().deleteMany({ userId })
  })

  afterAll(async () => {
    await users().deleteMany({ email: EMAIL })
    await store.mcpOAuthClients().deleteOne({ _id: clientId })
    await closeDb()
  })

  test('without two-factor authentication, the email code alone authorizes', async () => {
    const grant = await connect()

    expect((await ping(grant.accessToken)).status).toBe(200)
    expect((await refresh(grant.refreshToken)).status).toBe(200)
  })

  test('with two-factor authentication, the email code earns only a challenge', async () => {
    await enableMfa()
    const first = await authorize({ email: EMAIL, code: OTP })

    expect(first.status).toBe(200)
    const mfaToken = await mfaTokenFrom(first)

    expect(await grantsHeld()).toBe(0)

    const wrong = await authorize({ mfa_token: mfaToken, mfa_code: '000000' })

    expect(wrong.status).toBe(400)
    expect(await wrong.text()).toContain('That code is not valid')
    expect(await grantsHeld()).toBe(0)

    const code = codeFrom(await authorize({ mfa_token: mfaToken, mfa_code: nextTotp() }))
    const exchanged = await exchange(code)

    expect(exchanged.status).toBe(200)

    // The challenge is spent with its code.
    const replay = await authorize({ mfa_token: mfaToken, mfa_code: recoveryCodes[0]! })

    expect(replay.status).toBe(400)
    expect(await replay.text()).toContain('This sign-in has expired')
  })

  test('a recovery code also completes it', async () => {
    await enableMfa()
    const mfaToken = await mfaTokenFrom(await authorize({ email: EMAIL, code: OTP }))

    codeFrom(await authorize({ mfa_token: mfaToken, mfa_code: recoveryCodes.pop()! }))
  })

  test('one-click consent from a recent sign-in authorizes at once', async () => {
    await enableMfa()

    expect((await exchange(codeFrom(await consentAfter(1)))).status).toBe(200)
  })

  test('one-click consent without two-factor authentication never asks', async () => {
    expect((await exchange(codeFrom(await consentAfter(60)))).status).toBe(200)
  })

  test('one-click consent from an older sign-in asks for a code, then authorizes', async () => {
    await enableMfa()
    const mfaToken = await mfaTokenFrom(await consentAfter(11))

    expect(await grantsHeld()).toBe(0)
    const wrong = await authorize({ mfa_token: mfaToken, mfa_code: '000000' })

    expect(wrong.status).toBe(400)
    expect(await mfaTokenFrom(wrong)).toBe(mfaToken)
    expect(await grantsHeld()).toBe(0)

    const code = codeFrom(await authorize({ mfa_token: mfaToken, mfa_code: nextTotp() }))
    const { access_token: accessToken } = (await (await exchange(code)).json()) as {
      access_token: string
    }

    expect((await ping(accessToken)).status).toBe(200)
  })

  test('a made-up challenge earns nothing', async () => {
    await enableMfa()
    const response = await authorize({ mfa_token: 'not-a-challenge', mfa_code: nextTotp() })

    expect(response.status).toBe(400)
    expect(await grantsHeld()).toBe(0)
  })

  test('a password reset ends every grant, and the account can connect again', async () => {
    const grant = await connect()

    expect((await ping(grant.accessToken)).status).toBe(200)
    await nextSecond()
    await setPasswordWithEmailCode({ email: EMAIL, password: 'a new password 123', code: OTP })

    expect(await grantsHeld()).toBe(0)
    await expectRefused(grant)
    await nextSecond()
    expect((await ping((await connect()).accessToken)).status).toBe(200)
  })

  test('a two-factor reset by support ends every grant', async () => {
    await enableMfa()
    const grant = await connect()

    expect((await ping(grant.accessToken)).status).toBe(200)
    await nextSecond()
    expect(await mfa.resetMfaForSupport(userId)).toBe(true)

    expect(await grantsHeld()).toBe(0)
    await expectRefused(grant)
  })

  test('a deleted account’s grants are refused', async () => {
    const grant = await connect()

    expect((await ping(grant.accessToken)).status).toBe(200)
    await users().updateOne({ _id: new ObjectId(userId) }, { $set: { deletedAt: new Date() } })

    await expectRefused(grant)
  })

  test('a grant issued before a sign-out everywhere is refused even while stored', async () => {
    const grant = await connect()

    await nextSecond()
    await users().updateOne(
      { _id: new ObjectId(userId) },
      { $set: { sessionsInvalidBefore: Math.floor(Date.now() / 1000) } },
    )

    expect(await grantsHeld()).toBe(2)
    await expectRefused(grant)
  })

  test('new tokens keep the time their grant was approved', async () => {
    const grant = await connect()
    const approved = thisSecond()

    await nextSecond()
    const issuedLater = [
      (await (await refresh(grant.refreshToken)).json()) as Tokens,
      (await (await exchange(grant.pendingCode)).json()) as Tokens,
    ]

    await signOutEverywhereAt(approved)

    for (const tokens of issuedLater) {
      expect((await ping(tokens.access_token)).status).toBe(401)
      expect((await refresh(tokens.refresh_token)).status).toBe(400)
    }
  })

  test('a grant is dated from before its approval was checked', async () => {
    whileVerifying = () => signOutEverywhereAt(thisSecond())
    const code = codeFrom(await authorize({ email: EMAIL, code: OTP }))

    whileVerifying = undefined
    const response = await exchange(code)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  })

  test('a grant stored without an approval time is dated by its issue', async () => {
    const grant = await connect()

    await store.mcpRefreshTokens().updateMany({ userId }, { $unset: { approvedAt: '' } })
    const response = await refresh(grant.refreshToken)

    expect(response.status).toBe(200)
    expect((await ping(((await response.json()) as Tokens).access_token)).status).toBe(200)
  })
})
