import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie } from 'hono/cookie'
import { z } from 'zod'

import { redeemDeviceJoinToken } from '@/lib/agent/devices/join-tokens'
import { requestEmailOtp, verifyEmailOtp } from '@/lib/email-otp'
import { AppError } from '@/lib/errors'
import { signInTime, signInWithGoogleCode } from '@/lib/identity'
import { getDeletionRequest, requestAccountDeletion } from '@/lib/identity/account-deletion'
import { MAX_AVATAR_UPLOAD_BYTES, removeAvatar, uploadAvatar } from '@/lib/identity/avatar-upload'
import { setPasswordWithEmailCode, signInFromRequest } from '@/lib/identity/password'
import { updateProfile } from '@/lib/identity/profile'
import { FIRST_TOUCH_COOKIE, recordSignupSource } from '@/lib/identity/signup-source'
import { startSession } from '@/lib/identity/start-session'
import {
  abandonNativeSession,
  completeNativeSession,
  findNativeDeliveryTarget,
  findPendingNativeSession,
  redeemNativeSession,
  registerNativeSession,
} from '@/lib/native-auth'
import { clientIp, signInSource } from '@/lib/request-origin'
import { zv } from '@/lib/validate'
import * as authMiddleware from '@/middleware/auth' // per request: see auth.late-binding.test.ts
import { authMcpConnections } from '@/routes/auth-mcp-connections'
import { authMfa } from '@/routes/auth-mfa'
import { authPrivacy } from '@/routes/auth-privacy'
import { authSessions } from '@/routes/auth-sessions'
import { socialAuth } from '@/routes/auth-social'
import { createRouter } from '@/routes/registry/router'

import type { NativeDeliveryTarget } from '@/lib/native-auth'
import type { AuthVariables } from '@/middleware/auth'

const requireAuth: typeof authMiddleware.requireAuth = (c, n) => authMiddleware.requireAuth(c, n)

const router = createRouter('/auth', new Hono<{ Variables: AuthVariables }>())

router.include(socialAuth)
router.include(authSessions)
router.include(authMcpConnections)
router.include(authMfa)
router.include(authPrivacy)

router.handle('auth.me.list', requireAuth, (c) => {
  const cliToken = c.get('cliToken')

  return c.json({ ...c.get('user'), ...(cliToken ? { cliToken } : {}) })
})

router.handle('auth.accountDeletion.list', requireAuth, async (c) =>
  c.json(await getDeletionRequest(c.get('userId'))),
)

router.handle('auth.accountDeletion.create', requireAuth, async (c) =>
  c.json(await requestAccountDeletion(c.get('user'), await c.req.json().catch(() => null)), 202),
)

router.handle('auth.me.update', requireAuth, async (c) =>
  c.json(await updateProfile(c.get('userId'), await c.req.json())),
)

export const avatarBodyLimit = bodyLimit({
  maxSize: MAX_AVATAR_UPLOAD_BYTES,
  onError: (c) =>
    c.json(
      {
        error: {
          code: 'avatar_too_large',
          message: 'Use an image under 2 MB',
          requestId: c.get('requestId'),
        },
      },
      413,
    ),
})

router.handle('auth.me.avatar.put', requireAuth, avatarBodyLimit, async (c) =>
  c.json(await uploadAvatar(c.get('userId'), new Uint8Array(await c.req.arrayBuffer()))),
)

router.handle('auth.me.avatar.delete', requireAuth, async (c) =>
  c.json(await removeAvatar(c.get('userId'))),
)

router.handle('auth.password.signIn.create', async (c) =>
  c.json(await startSession(c, await signInFromRequest(c))),
)

router.handle('auth.password.set.create', async (c) => {
  // Creates the account when the email is new.
  const signIn = await setPasswordWithEmailCode(await c.req.json().catch(() => null))

  await recordSignupSource(signIn.user, 'password', getCookie(c, FIRST_TOUCH_COOKIE))

  return c.json(await startSession(c, signIn))
})

// Email OTP sign-in/sign-up for teams not on Google Workspace. Errors follow
// the AppError envelope (unlike /google/sign-in, whose GraphQL-ish shape is
// what the external web login page expects).
router.handle('auth.email.requestCode.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null
  const email = typeof body?.email === 'string' ? body.email : ''

  await requestEmailOtp(email, clientIp(c), signInSource(c))

  return c.json({ ok: true })
})

router.handle('auth.email.verifyCode.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  const email = typeof body?.email === 'string' ? body.email : ''
  const code = typeof body?.code === 'string' ? body.code.trim() : ''

  const signedInAt = signInTime()
  const user = await verifyEmailOtp(email, code)

  await recordSignupSource(user, 'email', getCookie(c, FIRST_TOUCH_COOKIE))

  // nuphos.ai's server says so when it makes this call; Google sign-in below is
  // recorded the same way. It only leaves an address out, never supplies one.
  return c.json(await startSession(c, { user, signedInAt }, body?.viaWebsite === true))
})

// ── Native-app sign-in (RFC 8252). These endpoints are unauthenticated by
// necessity — see lib/native-auth.ts for why that is safe. ──

router.handle('auth.native.session.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  const { handle, expiresInSec } = await registerNativeSession({
    redirectUri: body?.redirectUri,
    codeChallenge: body?.codeChallenge,
    codeChallengeMethod: body?.codeChallengeMethod,
    clientState: body?.clientState,
  })

  return c.json({ handle, expiresInSec }, 201)
})

// Strictly less powerful than redeem — see findNativeDeliveryTarget for the
// invariants that keep it that way. POST, and the handle in the body rather
// than the path, so it stays out of access logs and Referer headers.
router.handle('auth.native.session.delivery.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  const delivery = await findNativeDeliveryTarget(body?.handle)

  if (!delivery) {
    throw new AppError(404, 'invalid_handle', 'This sign-in request is no longer valid')
  }

  return c.json(delivery)
})

router.handle('auth.native.session.redeem.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  const signIn = await redeemNativeSession(body?.handle, body?.codeVerifier, body?.code)

  return c.json(await startSession(c, signIn))
})

// `nuphos agent --join`: a one-time token from the device's owner becomes a
// credential for this device alone. No session is involved, so this stays public.
const deviceJoinSchema = z.object({
  token: z.string().min(1).max(200),
  label: z.string().trim().min(1).max(200),
  platform: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(64).optional(),
})

router.handle('auth.devices.join.create', zv('json', deviceJoinSchema), async (c) => {
  const { token, ...device } = c.req.valid('json')
  const joined = await redeemDeviceJoinToken(token, device)

  if (!joined)
    throw new AppError(401, 'invalid_join_token', 'This join token is invalid, used or expired')

  return c.json(joined, 201)
})

router.handle('auth.google.signIn.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    code?: unknown
    redirectUri?: unknown
    handle?: unknown
    firstTouch?: unknown
  } | null
  const code = typeof body?.code === 'string' ? body.code : null
  const redirectUri = typeof body?.redirectUri === 'string' ? body.redirectUri : undefined
  const handle = typeof body?.handle === 'string' && body.handle !== '' ? body.handle : undefined

  if (!code || !redirectUri) {
    return c.json(
      {
        errors: [
          {
            message: 'Failed to sign in',
            extensions: {
              description: !code
                ? 'Missing Google authorization code'
                : 'Missing Google redirect URI',
            },
          },
        ],
      },
      400,
    )
  }

  // Resolved up front so the success and failure paths below can both return to the app.
  let delivery: NativeDeliveryTarget | null = null

  if (handle) {
    delivery = await findPendingNativeSession(handle)
    if (!delivery) {
      return c.json(
        {
          errors: [
            {
              message: 'Failed to sign in',
              extensions: {
                description: 'This sign-in request has expired — please try again from the app',
              },
            },
          ],
        },
        400,
      )
    }
  }

  try {
    const signedInAt = signInTime()
    const user = await signInWithGoogleCode(code, redirectUri)

    // nuphos.ai's server makes this call, so it forwards the browser's cookie.
    await recordSignupSource(user, 'google', body?.firstTouch)

    if (handle && delivery) {
      // No session here: the app starts its own by redeeming, so neither the
      // landing page nor the browser sees a credential.
      const completed = await completeNativeSession(handle, user.id, signedInAt)

      if (!completed) {
        return c.json(
          {
            errors: [
              {
                message: 'Failed to sign in',
                extensions: {
                  description: 'This sign-in request has expired — please try again from the app',
                },
              },
            ],
            nativeDelivery: delivery,
          },
          400,
        )
      }

      // `code` must reach the app only via the loopback redirect — it is what
      // proves the redeemer is the machine that just authenticated.
      return c.json({
        // The browser still never sees a credential, but the public user id is
        // needed by nuphos.ai to merge the anonymous download visitor into the
        // same PostHog person the desktop app identifies after redemption.
        data: { googleSignIn: { user: { id: user.id } } },
        nativeDelivery: { ...delivery, code: completed.deliveryCode },
      })
    }

    // Without a handle, only the nuphos.ai website's server calls this.
    return c.json({ data: { googleSignIn: await startSession(c, { user, signedInAt }, true) } })
  } catch (e) {
    if (handle) await abandonNativeSession(handle)

    return c.json(
      {
        errors: [
          {
            message: 'Failed to sign in',
            extensions: {
              description: e instanceof Error ? e.message : String(e),
              ...(e instanceof AppError ? { code: e.code, details: e.details } : {}),
            },
          },
        ],
        // Lets the landing page bounce the browser back to the app with the
        // failure, rather than leave it waiting on a listener nothing will hit.
        ...(delivery ? { nativeDelivery: delivery } : {}),
      },
      e instanceof AppError && e.status === 403 ? 403 : 400,
    )
  }
})

export const auth = router.mount()
