import { authenticateFromCookies } from '@/lib/cookie-auth'
import { requestEmailOtp } from '@/lib/email-otp'
import { getClient } from '@/lib/oauth/store'
import { signConsentToken } from '@/lib/oauth/tokens'
import { clientIp, signInSource } from '@/lib/request-origin'
import { redirectBackWithError, validateAuthorize } from '@/routes/oauth/authorize-validate'
import { consentPage, oneClickConsentPage } from '@/routes/oauth/consent-pages'
import { CONSENT_TOKEN_TTL_SEC, consentPageHeaders, escapeHtml } from '@/routes/oauth/shared'
import { handleAuthorizePost } from './authorize-post'
import {
  INVALID_TEAM_ERROR,
  requestedTeamsValid,
  teamOptions,
  validRequestedTeams,
  withTeamIds,
} from './authorize-teams'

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
      teamIds: c.req.queries('team_ids'),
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
    const clientName = client?.clientName ?? null

    // A browser that already carries a valid Nuphos session skips the OTP and
    // gets a one-click Authorize button. `prompt=login` forces the login form.
    if (c.req.query('prompt') !== 'login') {
      const cookieUser = (await authenticateFromCookies(c.req.header('Cookie')))?.user

      if (cookieUser) {
        const teams = await teamOptions(cookieUser.id)
        const consentToken = signConsentToken({
          userId: cookieUser.id,
          clientId: validation.params.clientId,
          ttlSec: CONSENT_TOKEN_TTL_SEC,
        })

        if (!requestedTeamsValid(validation.params, teams)) {
          return c.html(
            oneClickConsentPage(
              withTeamIds(validation.params, validRequestedTeams(validation.params, teams)),
              {
                clientName,
                email: cookieUser.email,
                teams,
                consentToken,
                error: INVALID_TEAM_ERROR,
                explicitTeamChoice: true,
              },
            ),
            400,
          )
        }

        return c.html(
          oneClickConsentPage(validation.params, {
            clientName,
            email: cookieUser.email,
            teams,
            consentToken,
            explicitTeamChoice: q.require_team_choice === '1',
          }),
        )
      }
    }

    return c.html(
      consentPage(validation.params, {
        clientName,
        explicitTeamChoice: q.require_team_choice === '1',
      }),
    )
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

  router.handle('oauth.authorize.create', handleAuthorizePost)
}
