import { getCookie } from 'hono/cookie'

import { authenticateFromCookies } from '@/lib/cookie-auth'
import { requestEmailOtp, verifyEmailOtp } from '@/lib/email-otp'
import { AppError } from '@/lib/errors'
import { signInTime } from '@/lib/identity/auth'
import { isMfaEnabled } from '@/lib/identity/mfa'
import { createMfaChallenge, verifyMfaChallenge } from '@/lib/identity/mfa-challenge'
import { FIRST_TOUCH_COOKIE, recordSignupSource } from '@/lib/identity/signup-source'
import { isRecentlyVerified } from '@/lib/identity/step-up'
import { clientIp, signInSource } from '@/lib/request-origin'
import { getClient, issueAuthCode } from '@/lib/oauth/store'
import { signConsentToken, verifyConsentToken } from '@/lib/oauth/tokens'
import { redirectBackWithError, validateAuthorize } from '@/routes/oauth/authorize-validate'
import { consentPage, mfaPage, oneClickConsentPage } from '@/routes/oauth/consent-pages'
import { CONSENT_TOKEN_TTL_SEC, consentPageHeaders, escapeHtml } from '@/routes/oauth/shared'

import type { NuphosUser } from '@/lib/identity/types'
import type { Router } from '@/routes/registry/router'
import type { BlankEnv } from 'hono/types'

export function registerOauthAuthorizeRoutes(router: Router<'/oauth', BlankEnv>) {
  // GET /oauth/authorize — render consent + login.
  router.handle('oauth.authorize.list', async (c) => {
    const q = c.req.query()
    const validation = await validateAuthorize({
      responseType: q.response_type ?? '',
      clientId: q.client_id ?? '',
      redirectUri: q.redirect_uri ?? '',
      state: q.state ?? '',
      scope: q.scope ?? '',
      codeChallenge: q.code_challenge ?? '',
      codeChallengeMethod: q.code_challenge_method ?? '',
      resource: q.resource ?? '',
    })

    consentPageHeaders(c)
    if (!validation.ok) {
      if (validation.safe && q.redirect_uri) {
        return c.redirect(
          redirectBackWithError(
            q.redirect_uri,
            q.state ?? '',
            validation.error,
            validation.description,
          ),
        )
      }

      return c.html(
        `<p>${escapeHtml(validation.error)}: ${escapeHtml(validation.description)}</p>`,
        400,
      )
    }

    const client = await getClient(validation.params.clientId)

    // A browser that already carries a valid Nuphos session skips the OTP and
    // gets a one-click Authorize button. `prompt=login` forces the login form.
    if (c.req.query('prompt') !== 'login') {
      const cookieUser = (await authenticateFromCookies(c.req.header('Cookie')))?.user

      if (cookieUser) {
        return c.html(
          oneClickConsentPage(validation.params, {
            clientName: client?.clientName ?? null,
            email: cookieUser.email,
            consentToken: signConsentToken({
              userId: cookieUser.id,
              clientId: validation.params.clientId,
              ttlSec: CONSENT_TOKEN_TTL_SEC,
            }),
          }),
        )
      }
    }

    return c.html(consentPage(validation.params, { clientName: client?.clientName ?? null }))
  })

  // POST /oauth/authorize/email — send the OTP to the entered address.
  router.handle('oauth.authorize.email.create', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null
    const email = typeof body?.email === 'string' ? body.email : ''

    if (!email) return c.json({ error: 'invalid_request' }, 400)
    try {
      await requestEmailOtp(email, clientIp(c), signInSource(c))
    } catch {
      // Don't leak whether the address exists / is configured; the page shows a
      // generic result either way.
    }

    return c.json({ ok: true })
  })

  // POST /oauth/authorize — verify OTP, mint the code, redirect back.
  router.handle('oauth.authorize.create', async (c) => {
    // Taken before anything about the person is checked, so a sign-out
    // everywhere that happens meanwhile is later than the grant.
    const approvedAt = new Date()
    const form = await c.req.parseBody()
    const get = (k: string) => (typeof form[k] === 'string' ? (form[k] as string) : '')

    const validation = await validateAuthorize({
      responseType: get('response_type'),
      clientId: get('client_id'),
      redirectUri: get('redirect_uri'),
      state: get('state'),
      scope: get('scope'),
      codeChallenge: get('code_challenge'),
      codeChallengeMethod: get('code_challenge_method'),
      resource: get('resource'),
    })

    consentPageHeaders(c)
    if (!validation.ok) {
      if (validation.safe && get('redirect_uri')) {
        return c.redirect(
          redirectBackWithError(
            get('redirect_uri'),
            get('state'),
            validation.error,
            validation.description,
          ),
        )
      }

      return c.html(
        `<p>${escapeHtml(validation.error)}: ${escapeHtml(validation.description)}</p>`,
        400,
      )
    }

    // For a challenge made below: dated before either first factor is checked.
    const signedInAt = signInTime()
    let userId: string
    const consentToken = get('consent_token')

    if (consentToken) {
      // Cookie-session consent: re-authenticate the cookie and check the CSRF
      // token binds to this user + client and hasn't expired.
      const identity = await authenticateFromCookies(c.req.header('Cookie'))

      if (
        !identity ||
        !verifyConsentToken(consentToken, identity.user.id, validation.params.clientId)
      ) {
        const client = await getClient(validation.params.clientId)

        return c.html(
          consentPage(validation.params, {
            clientName: client?.clientName ?? null,
            error: 'Your session could not be verified. Sign in with your email to continue.',
          }),
          400,
        )
      }
      // A grant outlives the session, so it needs a recent check like a new token does.
      if (!(await isRecentlyVerified(identity.user.id, identity.sessionId))) {
        const client = await getClient(validation.params.clientId)

        return c.html(
          mfaPage(validation.params, {
            clientName: client?.clientName ?? null,
            mfaToken: await createMfaChallenge(identity.user.id, false, signedInAt),
          }),
        )
      }
      userId = identity.user.id
    } else if (get('mfa_token')) {
      // The second step of an email sign-in, as POST /auth/mfa/verify is for the app,
      // or of a one-click consent from a session not verified recently.
      const mfaToken = get('mfa_token')

      try {
        userId = (await verifyMfaChallenge(mfaToken, get('mfa_code'))).userId
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        const client = await getClient(validation.params.clientId)

        return c.html(
          mfaPage(validation.params, {
            clientName: client?.clientName ?? null,
            mfaToken,
            error: err.message,
          }),
          400,
        )
      }
    } else {
      const email = get('email')
      const code = get('code')
      let user: NuphosUser

      try {
        user = await verifyEmailOtp(email, code)
        // A first-time email gets its account here.
        await recordSignupSource(user, 'oauth', getCookie(c, FIRST_TOUCH_COOKIE))
      } catch {
        const client = await getClient(validation.params.clientId)

        return c.html(
          consentPage(validation.params, {
            clientName: client?.clientName ?? null,
            error: 'Incorrect or expired code. Request a new one and try again.',
          }),
          400,
        )
      }
      // As in startSession: with two-factor authentication on, the email code
      // earns only a challenge, and the grant waits for the second factor.
      if (await isMfaEnabled(user.id)) {
        const client = await getClient(validation.params.clientId)

        return c.html(
          mfaPage(validation.params, {
            clientName: client?.clientName ?? null,
            mfaToken: await createMfaChallenge(user.id, false, signedInAt),
          }),
        )
      }
      userId = user.id
    }

    const authCode = await issueAuthCode({
      clientId: validation.params.clientId,
      userId,
      redirectUri: validation.params.redirectUri,
      codeChallenge: validation.params.codeChallenge,
      scope: validation.params.scope,
      resource: validation.params.resource,
      approvedAt,
    })

    const url = new URL(validation.params.redirectUri)

    url.searchParams.set('code', authCode)
    if (validation.params.state) url.searchParams.set('state', validation.params.state)

    return c.redirect(url.toString())
  })
}
