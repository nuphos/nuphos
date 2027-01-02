import { getCookie } from 'hono/cookie'

import { authenticateFromCookies } from '@/lib/cookie-auth'
import { verifyEmailOtp } from '@/lib/email-otp'
import { AppError } from '@/lib/errors'
import { signInTime } from '@/lib/identity/auth'
import { isMfaEnabled } from '@/lib/identity/mfa'
import { createMfaChallenge, verifyMfaChallenge } from '@/lib/identity/mfa-challenge'
import { FIRST_TOUCH_COOKIE, recordSignupSource } from '@/lib/identity/signup-source'
import { isRecentlyVerified } from '@/lib/identity/step-up'
import { getClient, getGrantUser, issueAuthCode } from '@/lib/oauth/authorize-store'
import { verifyTeamChoiceToken } from '@/lib/oauth/team-choice-token'
import { verifyConsentToken } from '@/lib/oauth/tokens'
import { redirectBackWithError, validateAuthorize } from '@/routes/oauth/authorize-validate'
import { consentPage, mfaPage } from '@/routes/oauth/consent-pages'
import { consentPageHeaders, escapeHtml } from '@/routes/oauth/shared'

import {
  EXPLICIT_TEAM_ERROR,
  INVALID_TEAM_ERROR,
  teamChoiceStep,
  teamOptions,
  teamSelectionErrorPage,
  withTeamIds,
} from './authorize-teams'

import type { NuphosUser } from '@/lib/identity/types'
import type { AuthorizeFlow } from './authorize-teams'
import type { Context } from 'hono'

/** POST /oauth/authorize — verify the sign-in and team choice, mint the code, redirect back. */
export async function handleAuthorizePost(c: Context): Promise<Response> {
  // Taken before anything about the person is checked, so a sign-out
  // everywhere that happens meanwhile is later than the grant.
  const approvedAt = new Date()
  const form = await c.req.parseBody({ all: true })
  const values = (k: string) => {
    const value = form[k]

    if (Array.isArray(value)) return value
    if (value === undefined) return []

    return [value]
  }
  const get = (k: string) => {
    const last = values(k).at(-1)

    return typeof last === 'string' ? last : ''
  }

  const validation = await validateAuthorize({
    responseType: get('response_type'),
    clientId: get('client_id'),
    redirectUri: get('redirect_uri'),
    state: get('state'),
    scope: get('scope'),
    teamIds: form.team_ids,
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

  const client = await getClient(validation.params.clientId)
  const clientName = client?.clientName ?? null
  // For a challenge made below: dated before either first factor is checked.
  const signedInAt = signInTime()
  const explicitTeamChoice = get('require_team_choice') === '1'
  const allTeamsSelected = explicitTeamChoice && get('all_teams') === '1'
  // Choosing all teams is the choice, so no later page asks for it again.
  const requireTeamChoice = explicitTeamChoice && !allTeamsSelected
  const requestedTeams = allTeamsSelected ? [] : (validation.params.teamIds ?? [])
  let grantApprovedAt = approvedAt
  let userId: string
  let flow: AuthorizeFlow
  const consentToken = get('consent_token')

  if (consentToken) {
    // Cookie-session consent: re-authenticate the cookie and check the CSRF
    // token binds to this user + client and hasn't expired.
    const identity = await authenticateFromCookies(c.req.header('Cookie'))

    if (
      !identity ||
      !verifyConsentToken(consentToken, identity.user.id, validation.params.clientId)
    ) {
      return c.html(
        consentPage(validation.params, {
          clientName,
          error: 'Your session could not be verified. Sign in with your email to continue.',
          explicitTeamChoice: requireTeamChoice,
        }),
        400,
      )
    }
    userId = identity.user.id
    flow = { kind: 'one-click', email: identity.user.email, consentToken }

    if (requireTeamChoice && requestedTeams.length === 0) {
      const page = await teamSelectionErrorPage({
        flow,
        params: validation.params,
        clientName,
        userId,
        selected: [],
        error: EXPLICIT_TEAM_ERROR,
      })

      return c.html(page.html, page.status)
    }
    const teams = await teamOptions(userId)
    const allowed = new Set(teams.map((team) => team.id))
    const validTeams = requestedTeams.filter((id) => allowed.has(id))

    if (validTeams.length !== requestedTeams.length) {
      const page = await teamSelectionErrorPage({
        flow,
        params: validation.params,
        clientName,
        userId,
        selected: validTeams,
        error: INVALID_TEAM_ERROR,
      })

      return c.html(page.html, page.status)
    }
    // A grant outlives the session, so it needs a recent check like a new token does.
    if (!(await isRecentlyVerified(identity.user.id, identity.sessionId))) {
      const mfaToken = await createMfaChallenge(identity.user.id, false, signedInAt)

      return c.html(
        mfaPage(withTeamIds(validation.params, requestedTeams), {
          clientName,
          mfaToken,
          explicitTeamChoice: requireTeamChoice,
        }),
      )
    }
  } else if (get('team_choice_token')) {
    // Team choice after an email code or second factor proved the person.
    // The signed continuation carries the person, client and approval time.
    const token = get('team_choice_token')
    const claims = verifyTeamChoiceToken(token, validation.params.clientId)

    if (!claims || !(await getGrantUser(claims.userId, claims.approvedAt))) {
      return c.html(
        consentPage(validation.params, {
          clientName,
          error: 'This sign-in has expired or could not be verified. Sign in again.',
          explicitTeamChoice: requireTeamChoice,
        }),
        400,
      )
    }
    userId = claims.userId
    grantApprovedAt = claims.approvedAt
    flow = { kind: 'team-choice', token }
  } else if (get('mfa_token')) {
    // The second step of an email sign-in, as POST /auth/mfa/verify is for the app,
    // or of a one-click consent from a session not verified recently.
    const mfaToken = get('mfa_token')

    try {
      userId = (await verifyMfaChallenge(mfaToken, get('mfa_code'))).userId
    } catch (err) {
      if (!(err instanceof AppError)) throw err

      return c.html(
        mfaPage(validation.params, {
          clientName,
          mfaToken,
          error: err.message,
          explicitTeamChoice: requireTeamChoice,
        }),
        400,
      )
    }
    const choice = await teamChoiceStep({
      userId,
      params: validation.params,
      clientName,
      approvedAt,
      explicitTeamChoice: requireTeamChoice,
    })

    if (choice) return c.html(choice.html, choice.status)
    flow = { kind: 'email' }
  } else {
    const email = get('email')
    const code = get('code')
    let user: NuphosUser

    try {
      user = await verifyEmailOtp(email, code)
      // A first-time email gets its account here.
      await recordSignupSource(user, 'oauth', getCookie(c, FIRST_TOUCH_COOKIE))
    } catch {
      return c.html(
        consentPage(validation.params, {
          clientName,
          error: 'Incorrect or expired code. Request a new one and try again.',
          explicitTeamChoice: requireTeamChoice,
        }),
        400,
      )
    }
    // As in startSession: with two-factor authentication on, the email code
    // earns only a challenge, and the grant waits for the second factor.
    if (await isMfaEnabled(user.id)) {
      const mfaToken = await createMfaChallenge(user.id, false, signedInAt)

      return c.html(
        mfaPage(validation.params, {
          clientName,
          mfaToken,
          explicitTeamChoice: requireTeamChoice,
        }),
      )
    }
    userId = user.id
    const choice = await teamChoiceStep({
      userId,
      params: validation.params,
      clientName,
      approvedAt,
      explicitTeamChoice: requireTeamChoice,
    })

    if (choice) return c.html(choice.html, choice.status)
    flow = { kind: 'email' }
  }

  const renderTeamError = async (selected: string[], error: string) => {
    const page = await teamSelectionErrorPage({
      flow,
      params: validation.params,
      clientName,
      userId,
      selected,
      error,
    })

    return c.html(page.html, page.status)
  }

  if (requireTeamChoice && requestedTeams.length === 0)
    return renderTeamError([], EXPLICIT_TEAM_ERROR)
  const teams = await teamOptions(userId)
  const allowed = new Set(teams.map((team) => team.id))
  const validTeams = requestedTeams.filter((id) => allowed.has(id))

  if (validTeams.length !== requestedTeams.length)
    return renderTeamError(validTeams, INVALID_TEAM_ERROR)
  const teamIds = requestedTeams.length ? requestedTeams : undefined
  const authCode = await issueAuthCode({
    clientId: validation.params.clientId,
    userId,
    redirectUri: validation.params.redirectUri,
    codeChallenge: validation.params.codeChallenge,
    scope: validation.params.scope,
    ...(teamIds ? { teamIds } : {}),
    resource: validation.params.resource,
    approvedAt: grantApprovedAt,
  })

  const url = new URL(validation.params.redirectUri)

  url.searchParams.set('code', authCode)
  if (validation.params.state) url.searchParams.set('state', validation.params.state)

  return c.redirect(url.toString())
}
